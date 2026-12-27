/**
 * The in-app Guide: what the dashboard is for, the first steps, daily use, computers, and the
 * owner's tasks. Plain Markdown, so the same source renders for people (GuideView) and is served to
 * Claude (`/api/guide`, `phd_guide`): Claude on ANY surface can re-read it.
 *
 * >>> RULE (owner, 22 Dec 2026): a person with no technical background must be able to follow it.
 * Say what something does for the reader before how to do it. Explain a technical word where it
 * first appears, or in "Words you will see". Give the folder for every command and what the reader
 * should see afterwards. What only Claude needs goes in the last section.
 *
 * >>> RULE: keep it factual. Every command, page, button and tool named here must exist. No counts
 * that go stale. When one is added or renamed, change it here in the same commit
 * (test/guide.test.ts checks the commands, the tools and the links).
 *
 * >>> RULE: "Connect a computer" and "Control background sync" also live in `GUIDE.md` and in
 * chapter 05 of the user guide. Change the three together.
 */

/** The parts of the list on the left, in reading order. */
export type GuideGroup = "Start here" | "Every day" | "Your computers" | "For the owner" | "Help";
export interface GuideSection { id: string; group: GuideGroup; title: string; body: string }

export const GUIDE: GuideSection[] = [
  {
    id: "overview",
    group: "Start here",
    title: "What this app does",
    body: `Claude Code is an assistant that writes software on your computer. It is good at the work, but every new conversation starts with no memory of the last one.

![The Home page: what waits for you, the latest conversations and your projects](/guide/home.webp)

**PhD Engineer is the notebook that you and Claude share.** It keeps your rules, the list of work, the decisions and the conversations. You read it in a browser on a computer, tablet or phone. Claude reads the same notebook and writes in it.

### What you can do here

| You want to | Where to look |
|---|---|
| See what needs doing and what is finished | **Boards**, or the **Board** tab of a project |
| Read what Claude did and why | The **History** of a card, or the **Activity** tab of a project |
| Make Claude follow your rules every time | The **SOP** tab of a project |
| Read a conversation from any of your computers | **Sessions** |
| Keep documents, notes and pictures | The **Knowledge** tab of a project, **Drive** and **Files** |
| Let Claude Code on a computer use all this | **Connect** |
| Bring back something you deleted | **Bin** |

### How the work goes

1. You describe one piece of work on a **card**.
2. Claude picks up the card on your computer, follows your rules and moves the card along the board.
3. You try the result. Accept it, or say what to fix and the card goes back to Claude.

### The two parts

- **The dashboard** is this website. It cannot look inside your computer.
- **phd** is a small helper program for each computer where you use Claude Code. It gives Claude your rules and sends the conversations and the state of the code to this website.

You can use the dashboard without the helper. You need it only where Claude Code works on files.

**New here?** Continue with [Your first steps](/guide?section=first-steps). If a word is new to you, look in [Words you will see](/guide?section=words).`,
  },
  {
    id: "first-steps",
    group: "Start here",
    title: "Your first steps",
    body: `Follow the steps in order. The first three need only a browser.

### 1. Make a project

A project keeps the work, rules and documents of one job together.

1. Open [Projects](/projects) and choose **New project**.
2. Type a **Name**, such as My website. If you are not sure about the other fields, leave them as they are.
3. Choose **Create project**.

![The window New project with the name My website typed in](/guide/new-project.webp)

**You should see** the page of your new project. It already has a board and a starter list of rules.

### 2. Write down one piece of work

1. Open the **Board** tab of the project.
2. At the bottom of **To do**, choose **Add card**. Type what you want, such as Add a Contact button.
3. Pick **Task** for new work or **Bug** for something that is broken. Save the card.
4. Open the card. Under **Description**, write how you will know the result is right.

![The Board tab of a new project, with Add card at the bottom of To do](/guide/add-card.webp)

**You should see** your card in the **To do** column.

### 3. Read the rules Claude will follow

Open the **SOP** tab. It lists the steps Claude follows for every change. Edit or remove what does not fit your project.

### 4. Connect the computer where you use Claude Code

Follow [Connect a computer](/guide?section=connect). You do this once for each computer. Skip it if you only want to use the website.

### 5. Ask Claude to start

1. On that computer, open Claude Code in the folder of your project.
2. Type a request in your own words, such as "Work on the first card in To do."

**You should see** the card move to **Working on it** on the board. The conversation appears in [Sessions](/sessions).

### 6. Check the result

When the card reaches the **UAT** column, it is your turn. Open the card, read how to check the result and try it.

- If it is right, choose **Accept**. The card moves to **Done**.
- If it is not, write what is wrong and choose **Request rework**. Claude reads your note first.`,
  },
  {
    id: "words",
    group: "Start here",
    title: "Words you will see",
    body: `Look here when you meet a word you do not know.

| Word | What it means |
|---|---|
| **Agent** | The helper program **phd** on your computer. |
| **Bench** | The folder that holds several Frappe apps. Frappe is a system for building business software. |
| **Board** | A page with columns that shows how far each piece of work is. |
| **Branch** | A separate line of work in a project's files. |
| **Card** | One piece of work on the board. |
| **Claude Code** | The assistant that writes software on your computer. |
| **Commit** | A saved point in the history of a project's files. |
| **Dashboard** | This website. |
| **Git** | The program that keeps the history of a project's files. |
| **GitHub, GitLab** | Websites that store projects kept with Git. |
| **Hook** | A small action that runs by itself, for example when you send Claude a message. |
| **Lane** | One column of the board. |
| **Linked folder** | A folder on your computer that belongs to one project here. |
| **MCP** | The connection that lets Claude use this dashboard. |
| **Memory** | Facts about a project that Claude should still know next month. |
| **Owner** | The person who set up this dashboard and decides who may use it. |
| **Prompt** | The text you send to Claude. |
| **Repository** | A project's files together with their history. |
| **Session** | One conversation with Claude Code. |
| **Skill** | A folder of instructions that teaches Claude one subject. |
| **SOP** | Standing operating procedure. It is the list of rules Claude follows in a project. |
| **Sync** | Making two copies the same, here and on your computer. |
| **Terminal** | The program on your computer where you type commands. |
| **Token** | A private key that lets a program in. Treat it like a password. |
| **UAT** | User acceptance testing. In this column you check the result yourself. |`,
  },
  {
    id: "board",
    group: "Every day",
    title: "The board: follow the work",
    body: `The board shows what is waiting, what Claude is doing and what needs your check. Each card is one piece of work.

| Column | What it means | Whose turn |
|---|---|---|
| **To do** | Waiting to be started | Yours or Claude's |
| **Working on it** | Being done now, one card at a time | Claude |
| **Testing** | Done, and being tried | Claude |
| **UAT** | Ready for you to check | You |
| **Done** | You accepted it | Nobody |

### Add a card

1. Choose **Add card** at the bottom of a column and type a title.
2. Pick **Task** for new work or **Bug** for something broken.
3. Open the card and write under **Description** what should happen when it is finished.

You can also ask Claude to add a card.

### Check finished work

1. Open a card in **UAT**. The note from Claude says how to check it.
2. Try the result. Choose **Accept** if it is right. Only you can move a card to **Done**.
3. If something is wrong, write it down and choose **Request rework**. Claude sees your words with its next message.

### Good to know

- An open board does not change by itself when Claude works on it. Switch to another tab or app and come back, or choose **Refresh**. Your search and filters stay as they are.
- What you type in a card stays in your browser until you save it, also when you close the card or lose the connection. Open the card again to save it. **Discard** throws it away. If somebody deletes the card, restore it from the **Bin**: your words are still in it.
- **All**, **Tasks** and **Bugs** count the cards in **To do**, **Working on it** and **Testing**. Cards in **UAT** and **Done** are still there and can be searched.
- The **History** of a card shows each move, who made it and why.
- Every card has a short name such as \`#card12\`, and every project one such as \`#proj3\`. You can use them when you write to Claude.
- Drag a card to move it. With the keyboard, press **Space** on a card, use the arrow keys and press **Space** again. **Esc** puts it back.
- On a phone, swipe sideways to see the other columns. Open a card to move it.
- On a Frappe bench, one board serves all apps. Each card names its app, and the picker above the columns shows one app at a time.`,
  },
  {
    id: "sop",
    group: "Every day",
    title: "Your rules, and how Claude remembers them",
    body: `You write your rules once, in the **SOP** tab of a project. Claude then gets them at every start, so you do not have to repeat them.

### Change the rules

1. Open the project and choose **SOP**.
2. Add, edit or remove steps. Write each one as an instruction, such as "Run the tests before you say it is finished."

**You should see** Claude follow the new rules in its next conversation. This works on each computer where the project is linked.

Above the steps, open **Always included in Claude's instructions** to see the rules that every project has, such as keeping the documentation up to date.

### When Claude gets the rules

1. At the start of each conversation, and when you continue an old one, Claude gets all the rules, your open cards and the project's memory.
2. When a conversation gets long, Claude Code shortens it. Claude then gets the full rules again.
3. With each message you send, Claude gets a short reminder and any new feedback you left on a card.
4. The rules are also saved in the project's own files, in \`.phd/SOP.md\`. Claude can read them on a computer that is not set up yet.

### If the dashboard does not answer

Claude Code starts all the same, and one line tells you how old the copy on this computer is. Claude then works with that copy: your open cards, what you wrote on them, the memory and the last log entries. Your rules hold as always.

Until the dashboard answers, Claude cannot move a card or write in the log. When you are online again, ask Claude to read the project again and to write down what it did. If it says that it does not have the dashboard's tools, type \`/mcp\` in Claude Code and reconnect **phd**.

### What the rules ask of Claude

- **Put the work on the board first**, with what, why and how to know it is right.
- **Write in the log** what you asked for, what was done and why.
- **Save facts in memory** that the code does not show, such as a decision or a limit.
- **Leave the last word to you.** Claude moves a card to **UAT**. You accept it.

You can close or clear a conversation at any time. The next one, on any computer, starts from the board, the log and the memory.`,
  },
  {
    id: "sessions",
    group: "Every day",
    title: "Read and continue conversations",
    body: `Every conversation with Claude Code in a linked folder appears in [Sessions](/sessions). You can follow the work from your phone while Claude works on a computer.

- **Find it again.** Give a conversation a name, or mark it with a star. Search looks at the name, first question, folder and computer.
- **Pictures** that you paste into Claude Code are saved with the project. See **Files**.
- **Delete** removes the copy here. The conversation on your computer stays.

### Continue on another computer

1. On the other computer, open Terminal in the folder of the same project.
2. Run \`phd pull\`.
3. Find the line that starts with \`claude --resume\`. Copy that line, paste it into the same window and press Return.

**You should see** Claude Code open with the earlier conversation. You can continue only your own conversations. Nothing on this computer is overwritten. If there is newer work here, \`phd\` stops and tells you what to do.

### If you worked without a connection

A conversation that ended without a connection is sent later. It goes by itself when you next start Claude Code in a linked folder. To send it at once, run \`phd sync\` in the project folder. While something waits, \`phd status\` says that it is **not sent yet**.

Do this within 30 days. After that, Claude Code deletes its own conversation files.

### Keep in mind

A conversation holds everything Claude read, including parts of your files. Give access to this dashboard only to people who may see your code. Keep passwords out of conversations.`,
  },
  {
    id: "files",
    group: "Every day",
    title: "Files and pictures",
    body: `### Where do I put something?

| You have | Put it in |
|---|---|
| A document or folder to keep or share | **Drive** |
| A logo, icon or picture of one project | The **Files** tab of the project, under **Assets** |
| A picture that belongs in a note or a card | Drop it into the text while you edit |
| A folder that teaches Claude a subject | **Skills** |

### Add files

Drag files from your computer into an open **Drive** folder or into **Assets**. The place that will receive them is highlighted. You can also use the upload button. If a file with the same name is already there, you choose **Replace**, **Keep both** or **Cancel** before anything is sent. A replaced file goes to the **Bin**.

To put a picture in a text, drop it into the editor, paste it or choose **Insert image**. Save the page after the picture appears.

### See and tidy everything

[Files](/files) lists every upload in one place, with its size, who added it and where it is used. The names are there at once. Where each file is used can take some seconds more, because the dashboard looks through everything ever written.

- Filter by project or kind, or show only files that nothing uses. That filter fills once every file has been looked up.
- Select one or several files to delete them. If a card or note still shows a file, you see where before you confirm. If you go on, the picture is missing there.
- Pasted pictures that nothing uses are removed after a while. Choose how long under **Settings → Files**.
- Assets and Drive files go to the **Bin** first, so you can bring them back. Pasted pictures do not. They are deleted for good.`,
  },
  {
    id: "sharing",
    group: "Every day",
    title: "Read, download and share documents",
    body: `### Read a document

1. Open a project and choose **Knowledge → Docs**.
2. Select a folder to open or close it, then select a page. **Expand all** opens every folder.
3. To find a page, type part of its title or folder in **Search pages**.

The expand button beside a text shows it on the full screen, in a narrow column that is easier to read. Press Escape to go back.

The list follows the folders in \`phd documentation\` on your computer. \`README.md\` comes first. Start file names with \`01-\`, \`02-\` to choose the order. On a Frappe bench, keep one folder for each app.

### Download the documents

Choose **Download ZIP** on the same page. Extract the ZIP before you open a page, so the pictures show.

### Let someone read without joining

A guest can read what you share and nothing else. Only the owner can share.

1. Choose **Share docs** or **Share project** in the project, or **Share folder** in an open **Drive** folder.
2. Type the exact email address of the person's Google account.
3. For documents, choose one page, the user pages, the developer pages or both. Pages you add later to a shared group are included.
4. Choose **Grant view access**, then **Copy link**. Send the link yourself.

The guest opens the link, or chooses **Open Guest Portal** on the sign-in page, and signs in with that Google account.

To stop sharing, open **Access → Guest Portal** and choose **Revoke**. The guest cannot open that link any more, but may have kept a copy of what they already saw. Each link is separate, so revoke every link this person has, also one for a folder above. A member of the workspace keeps their own access.

A shared project shows its name, description, columns and card titles. A shared folder includes everything inside it, also what you add later.`,
  },
  {
    id: "search",
    group: "Every day",
    title: "Find anything",
    body: `Press **Cmd K** on a Mac or **Ctrl K** on another computer. On a phone, use the magnifier at the top. One box searches projects, boards, cards, notes, documents, rules, memory, conversations, computers, skills and the names of files in **Drive**.

- **Type a few words.** Each word you add makes the list shorter. Capital letters do not matter, but spelling does.
- **Open a result** with the arrow keys and Return, or select it. A document opens at once, a note opens the list of notes. Esc closes the box.
- **Type a short name** such as \`#card12\` to go straight to that card.
- **Leave the box empty** to see what you opened lately and every page of the app.

Search does not look inside files, inside the text of conversations, in the log or in the **Bin**. Look for a conversation by its name or first question. For assets and pasted pictures, use the search on [Files](/files).

If a part could not be searched, the box says so.`,
  },
  {
    id: "skills",
    group: "Every day",
    title: "Skills: teach Claude a subject",
    body: `A **skill** is a folder of instructions that Claude reads when a task needs it, such as how your company writes reports. Keep skills on the [Skills](/skills) page and Claude can use them in every project.

### Add a skill

1. Choose **Add skill** and drop a folder or a ZIP. If it has no file named \`SKILL.md\`, one is made for you.
2. Check the name and the list of files, then choose **Add skill**. Keep the tab open until the upload is finished.
3. A skill from the owner is published at once, unless a safety check needs a look. A skill from anyone else waits until the owner chooses **Publish**. Claude can use it after that.

**Download template** gives you the files to fill in for a new skill.

### Use a skill

Claude sees the list of published skills and opens the one a task needs. To ask for one by name, type \`//\` in the **Prompt** tab of a project and choose it.

The skills Claude used in a project are listed in its **Prompt** tab, and the prompt tells Claude to read them before the next work. Choose **Remove** if one does not belong there. **Add back** brings it back.

If a skill is missing, Claude says so and offers to write it.

### Approve changes

A skill sent by Claude, by a computer or by a team member waits under **Update requests**. Read what changed and choose **Publish**. **Update all** publishes the requests that passed every safety check. The others have to be opened one by one. Only the owner can publish.

### Put skills on your computers

1. The owner opens **Skills**, marks the skills and chooses **Enable auto-sync**.
2. On each computer, run \`phd skills auto on\` in any folder.

**You should see** the marked skills in Claude Code the next time it starts. **Disable auto-sync** stops new versions and keeps the copies.

### Good to know

- Every version is kept. Open an older one and publish it to go back.
- A deleted skill can be restored for 30 days under **Deleted**.
- A large skill needs an \`index.md\` that lists its topics, so Claude opens only the pages it needs.
- \`phd skills install <name>\` puts one skill on one computer. \`phd skills push <folder>\` sends a folder from your computer to this page for review.
- To make one skill the same on this computer and here, run \`phd skills sync <name>\`. It gets the newer version, or sends yours for the owner to publish. If both sides changed, it stops and lists the files. The command is new in 0.3.5, so update \`phd\` first on this computer: open [Connect](/connect).
- A skill copy that you changed on your computer is never overwritten. \`phd skills status\` lists such copies.`,
  },
  {
    id: "code",
    group: "Every day",
    title: "Code and GitHub accounts",
    body: `The dashboard needs a **GitHub account** only to show pull requests and to look into private repositories. You can save several, for example one for work and one for your shop, and choose another one in each project. The **Code** tab of a project shows what the project is made of.

| Word | What it means |
|---|---|
| **Repository** | The place where the code of a project lives, with every saved version |
| **Account** | The name you sign in to GitHub with |
| **Token** | A password for programs. It opens only what you allow, and it ends on a day you choose |
| **Pull request** | A proposed change that waits for approval on GitHub |

### Get a token on GitHub

Do this once for each account.

1. Sign in to GitHub with the account that can open the repositories.
2. Open [Fine-grained tokens](https://github.com/settings/personal-access-tokens) there and choose **Generate new token**.
3. Write a name and choose the day when the token ends.
4. Under **Resource owner**, choose who the repositories belong to.
5. Under **Repository access**, choose **Only select repositories** and then the repositories you need. You can add more of them later.
6. Under **Permissions**, add **Contents** and **Pull requests** and give both **Read and write**.
7. Choose **Generate token** and copy it. GitHub shows it only once, so keep that page open until you have pasted it everywhere.

With **Read and write** you can also send code from your computer and merge pull requests here. To look only, **Read-only** is enough.

Is the owner of the repository not in the list of step 4? That happens when you were only invited to it. Make a [classic token](https://github.com/settings/tokens) with the right **repo** in its place, and choose **Classic token** under **Access method** below.

### Save the account here

Only an owner can do this.

1. Open [Settings → Git credentials](/settings?tab=git) and choose **Add account**.
2. Write a **Name** that you know again, for example \`Work\`. Leave **GitHub** and **Fine-grained token** as they are.
3. Paste the token under **Token**.
4. Choose **Check and save**.

![The form for a new account, with its name, the token and the button Check and save](/guide/add-account.webp)

**You should see** the account in the list, with its login name and the word **Active**. **Check only** tells you whose token it is and saves nothing.

If a project shows **Connect GitHub**, you can use that in place of a token. GitHub then gives access to all repositories of the account, not only to a few.

### Choose the account of a project

1. Open the project and choose **Edit** on **Overview**.
2. Look at **Repository**. The address of the project on GitHub belongs there, such as \`https://github.com/demo-work/website\`.
3. Choose the account under **GitHub account**.
4. Choose **Save**.

![The window Edit project, with the address of the repository and the account Work](/guide/project-account.webp)

**You should see** the account in **Code → Git**, beside **Pull requests**. For a product with several services, [one table](/guide?section=services) holds all accounts. Git on your computer has a setting of its own, and that section shows it too.

### Compare a computer with GitHub

1. Open Terminal in the linked folder and run \`phd git --fetch\`. It asks GitHub for news and changes no file.
2. Here, open the project and choose **Code**.
3. Choose **Git**.
4. Beside the computer, choose **Check GitHub**.

![The Git page of My website says that Home Mac is up to date](/guide/code-git.webp)

**You should see** whether this computer is ahead, behind or up to date.

### Let a token open one more repository

A token opens only the repositories that you chose for it. One that you make later is not among them, and Git then says \`Repository not found\` or \`403\`.

1. Sign in to GitHub with the account of the token.
2. Open [Fine-grained tokens](https://github.com/settings/personal-access-tokens) there and choose the name of the token.
3. Choose **Edit**.
4. Under **Repository access**, choose **Only select repositories**. GitHub may have put the choice on **All repositories**.
5. Choose the new repository, and check that the old ones are still in the list.
6. Choose **Update token**.

**You should see** that \`git push\` works for the new repository too. The token itself stays the same, so you do not have to paste it again. A classic token opens all repositories of its account and needs none of this.

### Renew a token

The dashboard warns the owner 7 days before a token ends, if GitHub gave a date.

1. Get a new token on GitHub, with the same account and for all repositories that your projects use.
2. In [Settings → Git credentials](/settings?tab=git), choose **Update access** beside the account.
3. Paste it under **New token** and choose **Check and update**.

![Two saved accounts, one with a token that ends within five days](/guide/account-renew.webp)

Your projects keep the account. Does your computer send code with this account? Then run \`git push\` in one of its folders in Terminal. If it says **Authentication failed**, run it once more, and paste the new token when Git asks for a password.

### What else is under Code

| Page | What it tells you |
|---|---|
| **Features, Stack, Directory** | The parts of the project, the software it uses and its folders |
| **Languages** | How much of the code is in each language |
| **Git** | The branch and changed files on each computer, and the pull requests |
| **Rust**, **Frappe** | Extra details for projects built on them |

The dashboard cannot see your computer, so these pages show what the helper \`phd\` sent last. To send it again, run these commands in the linked folder.

\`\`\`
phd index
phd git
\`\`\`

To say what a project is built on, open **Overview → Edit → Built on** and tick every item that applies. A Frappe bench has a section of its own in this Guide: **A Frappe bench and all its apps**.`,
  },
  {
    id: "connect",
    group: "Your computers",
    title: "Connect a computer",
    body: `Connect a computer if you use Claude Code on it. Claude then gets your rules, and its conversations appear here.

**Only using the website?** Skip this page. **Already connected?** Run \`phd status\` in the folder of your project. If it names the right project and \`phd doctor\` says **All good**, you are finished.

### Before you start

You need a Mac or a Linux computer with Claude Code, Git and Node.js 18 or newer. Node.js is a free program that the helper needs. To check it, open Terminal, type \`node --version\` and press Return. A number such as \`v22.1.0\` is right.

**To open Terminal on a Mac**, press Command and Space, type Terminal and press Return.

### Once for each computer

You can run these commands in any folder.

1. Open [Connect](/connect) on that computer. Copy the first command, under **Download and install on macOS or Linux**. Paste it into Terminal and press Return. A version number shows that it worked. The command is private and works for 15 minutes. Reload the page for a new one.
2. Copy the command that starts with \`phd login\` from the same page and run it. Open the link it shows. Check that both codes are the same, then choose **Approve**.
3. Run \`phd setup\`. It adds the rules, the dashboard tools and the PhD Engineer skill to Claude Code.
4. On a Mac, run the line below once, so that every new Terminal window knows \`phd\`. On Linux, write \`~/.bashrc\` in place of \`~/.zshrc\`.

\`\`\`
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
\`\`\`

**You should see** the computer in [Devices](/devices).

You do not need to copy the PhD Engineer repository to the computer. **Install from an existing local copy** on Connect is only for people who already have it.

### Once for each project folder

1. Open Terminal in the folder of your project. On a Mac, type \`cd\` and a space, drag the folder from Finder into Terminal and press Return.
2. Run \`git status\`. If it says **not a git repository**, this may be the wrong folder. For a project you got from GitHub, open the folder that came from there. Only for a brand-new project, run \`git init\` here.
3. Run \`phd link\`. Choose your project from the list. Type \`n\` only to make a new project.
4. Run \`phd doctor\`.

**You should see** the words **All good**. Open a new Claude Code conversation in that folder.

If the project's files are not on this computer yet, get them with Git first. You can link the same project on several computers. A backend, a website and apps side by side in one folder? Read [Several services in one folder](/guide?section=services) first.

### Update a computer

The website gets its updates for you. When you come back to an open tab, it checks for a new version. If you see **Dashboard update available**, save your work and choose **Reload dashboard**.

The helper is updated by you.

1. In [Devices](/devices), look for **Update to** beside a computer.
2. On that computer, open [Connect](/connect#agent), copy the first command again and run it in Terminal. Any folder will do.
3. Restart Claude Code.

**You should see** a line such as \`skill: 0.3.2 → 0.3.3\`. The PhD Engineer skill in Claude Code is updated too. Your sign-in and linked projects stay as they are, and background sync if you switched it on yourself.

**Did Terminal say "Background sync is off from now on"?** Older versions looked for changes every minute, also where nobody had asked for it. That has ended. New rules and pages still arrive while you work in Claude Code. If you want the regular check, [switch it on](/guide?section=sync).

### A new computer and the PhD Engineer skill

The skill teaches Claude the working method. \`phd setup\` installs it, so there is nothing extra to do. To have the skill on a computer that should not send anything here, open [Connect](/connect#agent) and choose **Only the skill, without the agent**.

### Only the tools, without the helper

Another program that supports MCP can use the dashboard directly. Its address is on [Connect](/connect), under **Alternative**. You then have no automatic rules and no conversations here.`,
  },
  {
    id: "services",
    group: "Your computers",
    title: "Several services in one folder",
    body: `A product often has several **services**: a backend, a website, a mobile app, a desktop app. They lie side by side in one folder, the **master folder**. This page is for you if you have such a folder. You do not have to be a developer to follow it.

**At the end** each service has its own board, its own rules and its own GitHub account, and Claude knows that they belong together.

**Before you begin** you need two things.

- The helper \`phd\` on this computer. [Connect a computer](/guide?section=connect) shows how to get it.
- A **token** for each GitHub account. That is a password for programs, and [Code and GitHub accounts](/guide?section=code) shows how to make one.

**To open Terminal on a Mac**, press Command and Space, type Terminal and press Return. The name before the \`%\` sign, on Linux before \`$\`, is the folder you are in. A new window starts in your home folder, and a \`~\` stands for it.

### One repository or several?

| Word | What it means |
|---|---|
| **Repository** | A folder that the program Git looks after as a whole. Git keeps every saved version of its files |
| **Commit** | One saved version |
| **GitHub** | A website that keeps a copy of a repository |
| **Push** | Sending your commits to GitHub |
| **Account** | The name you sign in to GitHub with |

GitHub gives access to a whole repository, never to one folder in it. So a service can have its own account only if it has its own repository.

| | One repository for everything | One repository for each service |
|---|---|---|
| **Choose it when** | The same people work on all services, with one account | A service has its own account, its own people or its own release dates |
| **Here you get** | One project with one board | A project for each service, and one for the master folder |

You do not need to know which one you have. The next command shows it, and asks before it changes anything.

### Link everything with one command

1. Open Terminal in the master folder. On a Mac, type \`cd\` and a space, drag the folder from Finder into Terminal and press Return.
2. Type this line and press Return. It shows what is in the folder.

   \`\`\`
   phd link --all
   \`\`\`

3. Read the list. To give a project another name or to leave a folder out, type its number, press Return and answer the question.
4. Type \`y\` and press Return.

![Terminal lists the services of My product and asks whether to go on](/guide/link-all-plan.webp)

**You should see** a check mark beside each service, and the address of a page with all of them.

![Three services and the master folder have a project now, and the desktop app is left out](/guide/link-all-done.webp)

The master folder has a project too. Use it for work that concerns several services.

If Terminal says \`unknown option --all\`, \`phd\` on this computer is an older one. Open [Connect](/connect) and update it.

### Give a folder its own repository

You need this in two cases. A service stands under **Left out**, so Git keeps no version of its files yet. Or the list says **one Git repository for everything**, and a service needs another account than the rest.

1. Open Terminal in the folder of the service. Its name must stand before the \`%\` sign. If a \`~\` stands there, stop: the next step would take your whole home folder.
2. Run these lines. The first one makes the repository. The second one keeps passwords and other private files out of it. The last one shows which files Git would keep.

   \`\`\`
   git init -b main
   (printf '\\n.env*\\nnode_modules\\n'; grep -v '^/' ../.gitignore) >> .gitignore
   git add --dry-run .
   \`\`\`

3. Read that list. A file with a password or a key must not be there. If one is, write its name in a line like this, and run the last line of step 2 again.

   \`\`\`
   echo "secrets.txt" >> .gitignore
   \`\`\`

4. Say which GitHub account this service uses, with its login name in place of \`demo-work\`. Two questions come first, for your name and your e-mail address. Return keeps what stands in brackets. Then Terminal says that the account was not set, and shows three steps. That is right, because GitHub does not know this folder yet.

   \`\`\`
   phd git account demo-work
   \`\`\`

5. Save the first version of the files.

   \`\`\`
   git add .
   git commit -m "First version"
   \`\`\`

6. Terminal showed three steps. Do the first one in the browser. It makes an empty repository on GitHub.
7. Let your token open the new repository too. [Code and GitHub accounts](/guide?section=code) shows how, under **Let a token open one more repository**.
8. Do the other two in Terminal. Copy each one from the word \`git\` to its end.
9. When Git asks for a password, paste the token and press Return. You see nothing while you paste.
10. Open Terminal in the master folder and run \`phd link --all\` again. It links only what is new.

![Terminal shows three steps that put the desktop app on GitHub](/guide/git-account-new.webp)

**You should see** the service in the list with its address on GitHub. Did Git say \`Repository not found\` or \`403\`? Then the token does not open the repository yet. Do step 7, and run the line with \`git push\` again.

**Did the service share the repository of the master folder before?** Then take it out there. Run these lines in the master folder. Put a name with a space in quotes, such as \`"mobile app"\`. Git writes \`rm\` beside each file, and yet nothing is deleted from this computer.

\`\`\`
git rm -r --cached backend
git commit -am "The backend has its own repository now"
\`\`\`

On another computer, the next \`git pull\` takes the files of this service out of the master folder. Give what is left of its folder another name there, and download the service as shown under **Later**.

**Claude can do steps 2, 3 and 5 for you.** Start Claude Code in the folder of the service and write: "Give this folder its own Git repository, and delete nothing. Show me the list of files before the first commit." The other steps stay yours.

### The GitHub account on this computer

Git sends the code from this computer to GitHub. Tell it once in each service which account to use.

1. Open Terminal in the folder of a service.
2. Run this line with the login name of its account.

   \`\`\`
   phd git account demo-work
   \`\`\`

3. Type the name and the e-mail address that your commits show. Return keeps what stands in brackets.
4. Save the new files of PhD Engineer and send them.

   \`\`\`
   git add .phd.json .phd CLAUDE.md
   git commit -m "Link to PhD Engineer"
   git push -u origin HEAD
   \`\`\`

5. When Git asks for a password, paste the token of this account and press Return. You see nothing while you paste.
6. Send the new state to the dashboard.

   \`\`\`
   phd git
   \`\`\`

![Terminal says that Git now uses demo-work in the folder backend](/guide/git-account.webp)

![Git asks for the password of demo-work and sends the files](/guide/first-push.webp)

**You should see** a line that begins with \`branch\` after the token, and a check mark after \`phd git\`. A Mac asks only once for each account and remembers the token, so from now on Claude can send code from this folder too. Do the same in the other services.

If step 3 ends with three steps in place of a check mark, the folder is not on GitHub yet. Do them first, as in steps 6 to 9 of **Give a folder its own repository**. Then go on with step 4.

### The GitHub account in the dashboard

The dashboard uses it to show pull requests. A **pull request** is a proposed change that waits for approval. Only an owner can choose accounts.

1. Save each account once in [Settings](/settings?tab=git), under **Git credentials**. [Code and GitHub accounts](/guide?section=code) shows how.
2. Open the project of the master folder and choose **Overview**. Go down to **Connected projects**.
3. Beside a service, choose **Choose account**.
4. Open the list **Choose an account** and choose the one you want.
5. Choose **Use it**.

![The services of My product, with the question whether the backend uses the account Work](/guide/service-account.webp)

**You should see** the login name beside the service. Repeat it for the others.

A line below a service says what is missing there and what to do, for example when a computer uses another account. After a change on the computer, run \`phd git\` in that folder, and the table shows it. The master folder can stay without an address and without an account.

### Where to start Claude Code

| You want to | Start Claude Code in |
|---|---|
| Change one service | The folder of that service. Claude gets its rules, its board and its notes |
| Change several services together | The master folder. Write the card on the board of **My product** and name the services in it |

Claude knows the other services and tells you when a change here needs one there. If Claude wants to send code with another account than you chose, Claude Code asks you first and names both.

### Later

- **A new service.** Put its folder into the master folder and run \`phd link --all\` there again.
- **Which account does each folder use?** Run \`phd git account --all\` in the master folder.
- **Another computer.** Get \`phd\` there from [Connect](/connect), and make a folder with the same name as the master folder. Download each service into it with a line like the one below, and paste the token when Git asks for a password. Then run \`phd link --all\`. It finds the projects you have and makes none twice.

\`\`\`
git clone https://demo-work@github.com/demo-work/backend.git
\`\`\`

A Frappe bench is a master folder too, with steps of its own. Open **A Frappe bench and all its apps** in this Guide.`,
  },
  {
    id: "sync",
    group: "Your computers",
    title: "Control background sync",
    body: `**Background sync is off unless you switch it on.** New rules and pages arrive while you work in Claude Code: when a session starts, after each answer and when the session ends. Your own pages are sent after each answer. For most people that is enough.

Switched on, the computer also looks for changes in its linked projects every minute, and for marked skills every five minutes, even when Claude is not running. Use it if you want to read new pages in the folder without opening Claude Code.

**Start or stop from any folder in Terminal. For a one-time sync, open the linked project folder.** Once you sign in with \`phd login\`, you can close the browser.

| What you want | Where to run it | Command |
| --- | --- | --- |
| See whether it is on | Any folder | \`phd status\` |
| Switch background sync on | Any folder | \`phd context start\` |
| Switch it off again | Any folder | \`phd context stop\` |
| Refresh one project and sync its documentation once | That project’s linked Git folder | \`phd context sync\` |

Each computer has its own setting. [Devices](/devices) shows **Background sync on** or **Background sync off** beside a computer with \`phd\` 0.3.6 or later.

**To sync once**

1. Open Terminal in your linked project. On a Mac, you can type \`cd\` followed by a space, drag the project folder from Finder into Terminal and press Return.
2. Run \`phd status\`. Check the project name and folder before continuing. If you see the wrong project, change folders.
3. Run \`phd context sync\` and wait for the result. In **Knowledge → Docs**, refresh the status and look for your computer’s latest check.

For example, if your linked folder is called **My website** on the Desktop, start here.

\`\`\`sh
cd "$HOME/Desktop/My website"
phd status
\`\`\`

After confirming the project name, run this command.

\`\`\`sh
phd context sync
\`\`\`

**While it runs**, Terminal shows each step. A project with thousands of pages takes some minutes the first time. After that only changed files are sent.

\`\`\`text
  ✓ Read 1,350 files on this computer
  ✓ Compared: 1,230 files already the same, 120 files to send (31.0 MB)
  Syncing 45 of 120  37%  11.2 MB of 31.0 MB  about 2 min left
\`\`\`

| What happens | What to do |
| --- | --- |
| It says **Synced** | Nothing. Both copies are the same |
| You want to stop | Press **Control + C**. Nothing is left half done. Run the command again later and it goes on from there |
| The internet drops | Wait. It tries again by itself. After 100 seconds without an answer it stops and names the files that are not done. Run the command again when you are online. Finished files are not sent twice |
| It lists files under a heading | Read the line below the names. It says what to do. All other files are done |
| A file is too large | Make the picture smaller than 5.5 MB, or split a page of more than 100,000 characters |

**After the computer restarts**, background sync begins again with your next Claude Code session, if you had switched it on. To begin at once, run \`phd context start\`.

**To skip skill checks even when Claude starts**, run \`phd skills auto off\` from any folder. Use \`phd skills auto on\` to allow them again. You can always check marked skills once with \`phd skills sync\`.

### If two copies differ

If you and the dashboard both changed a page, the sync leaves that file alone and names it. The other files are done.

1. Save your own text in another file.
2. In the project folder, run \`phd docs pull --accept-cloud\`. The replaced files are kept outside the project.
3. Copy your changes back in and run \`phd docs sync\`.

### If you deleted a page on this computer

1. In the project folder, run \`phd docs sync\`. It names each page that is missing here and removes nothing. Read the names.
2. If all of them should go, run \`phd docs sync --delete\`. It removes them from the dashboard at once, without asking again. They go to the **Bin**.

### Pause everything from one computer

In [Devices](/devices), **Mark offline** stops all sync from a computer until you choose **Resume device**. Until then \`phd\` there says **Device is offline. Resume it in Devices.** Neither \`phd context start\` nor signing in again undoes it. A computer that signed in with an access key needs \`phd\` 0.3.6 or newer for this. With an older one Claude there can still use the dashboard: update it, or revoke the key in [Access](/access).`,
  },
  {
    id: "commands",
    group: "Your computers",
    title: "Commands for Terminal",
    body: `You rarely need these. After \`phd setup\`, Claude Code runs most of them for you.

| Command | Where to run it | What it does |
|---|---|---|
| \`phd doctor\` | Project folder | Checks everything and prints how to fix each problem |
| \`phd status\` | Project folder | Shows who is signed in, which project this is, when it last synced and whether background sync is on |
| \`phd login --url <address>\` | Any folder | Signs this computer in |
| \`phd logout\` | Any folder | Signs this computer out and deletes the copies of your cards and notes on it |
| \`phd setup\` | Any folder | Adds the rules, tools and skill to Claude Code |
| \`phd setup --update\` | Any folder | Updates the skill and hooks, once \`phd\` itself is new. The command on [Connect](/connect) does both, so you rarely type this |
| \`phd setup --remove\` | Any folder | Removes the hooks and the connection from Claude Code |
| \`phd link\` | Project folder | Connects this folder to a project. With \`--project\` and a short name such as \`#proj3\` it does not ask |
| \`phd index\` | Project folder | Describes the code for the **Code** tab |
| \`phd git\` | Project folder | Sends the state of Git. Add \`--fetch\` to compare with GitHub first |
| \`phd sync\` | Project folder | Sends conversations that are not here yet |
| \`phd pull\` | Project folder | Brings a conversation from another computer |
| \`phd context sync\` | Project folder | Gets the rules and syncs the documents once |
| \`phd context show\` | Project folder | Shows the last copy of the project's rules, cards and notes and how old it is, also without internet |
| \`phd context start\`, \`phd context stop\` | Any folder | Switches background sync on or off. It is off unless you switch it on |
| \`phd skills status\` | Any folder | Lists skills that are behind or that you changed |
| \`phd skills sync <name>\` | Any folder | Makes one skill the same here and in the dashboard. Add \`--check\` to only see what would happen. Update \`phd\` first on this computer: open [Connect](/connect) |

Change the words between \`<\` and \`>\` and leave the signs out. If Terminal says that \`phd\` cannot be found, see [When something goes wrong](/guide?section=help).`,
  },
  {
    id: "first-run",
    group: "For the owner",
    title: "People and access",
    body: `The owner is the first person who signed in. Only an owner sees **People**, **Sign-in**, **Guest Portal** and **Audit** under **Access**.

### The first sign-in

1. Open the address that you got when the dashboard was put online.
2. Enter the **setup code**, your name, your email address and a password.

**You should see** the empty dashboard. You are now the owner and the code no longer works.

### Invite someone

1. Open **Access → People** and choose **Invite person**.
2. Send the link to the person.

They sign in with their own account and see the projects in this workspace. To let someone read one thing without joining, see [Read, download and share documents](/guide?section=sharing).

### Choose how people sign in

Under **Access → Sign-in** the owner can turn on email and password, Google and GitHub. You also choose how many browsers one person may use at once and after how many days they sign in again.

- You cannot turn off the way you use yourself, so you cannot lock yourself out.
- Turning off a way stops new sign-ins. Browsers that are signed in stay until you sign them out.
- If someone reaches their limit of browsers, the one they used least recently is signed out and says why.
- If GitHub asks to link an existing account, confirm it once with Google or your password.
- Signing in with GitHub does not connect your repositories.

### Remove access

| Tab in Access | What you can stop there |
|---|---|
| **People** | A person. **Sign-ins** shows their browsers and computers |
| **Browser sessions** | A browser where you are signed in |
| **Devices** | A computer that uses \`phd\` |
| **Connected apps** | A program that signed in through the browser |
| **Tokens** | A key for a script. It is shown once, when you make it |
| **Guest Portal** | A link you shared |
| **Audit** | Nothing. It lists who signed in, what was refused and what was changed |

A token is a secret like a password. Paste it only into the program that needs it, never into a chat or a card.`,
  },
  {
    id: "deploy",
    group: "For the owner",
    title: "Put the dashboard online",
    body: `Do this once. If you can already read this page on the internet, it is done.

You need a Google account and a Google Cloud project with billing turned on. Google Cloud is the service that runs the website for you.

1. Open the page \`deploy/README.md\` in this app's GitHub repository and choose **Open in Cloud Shell**. Cloud Shell is a Terminal in your browser. It gets the code for you, so there is nothing to install.
2. In the \`the-phd-engineer-project-dashboard\` folder, run this command. Put in your own project name and region.

\`\`\`
./deploy/deploy.sh --project <your Google Cloud project> --region <region>
\`\`\`

**You should see** the word **Done**, the address of your dashboard and a one-time **setup code**. Continue with [People and access](/guide?section=first-run).

To update the dashboard later, run \`git pull\` in the same folder and then the same command. Your data stays.

### Is everything working?

Open **Settings → Cloud**. It checks the database, the file storage, the secrets and the nightly clean-up. A part that needs attention says how to fix it. **Create folders** makes missing folders in the file storage.

### What the command makes

It creates the database (Firestore), the file storage (a Cloud Storage bucket), the secrets (Secret Manager), an account with access to only those, the website (Cloud Run) and a nightly clean-up.

### For developers

- To try the app on your own computer without Google Cloud, run \`PHD_DB_BACKEND=memory npm run dev\` in the dashboard folder and open \`http://127.0.0.1:4319\`. Nothing is saved.
- To use the real database engine on your computer, run \`npm run emulators\` and set \`FIRESTORE_EMULATOR_HOST=127.0.0.1:8085\`.
- To move data from the old local version, run \`npm run import-sqlite -- --db ./data/phd.db --objects ./data/objects\`. Add \`--dry-run\` first to see what would move. Keys are not copied.
- **Machine** in the menu appears only when the dashboard runs on your own computer with sign-in on. It shows owners its processor, memory, disk, open ports and running Claude Code programs.`,
  },
  {
    id: "data",
    group: "For the owner",
    title: "Where your data is kept",
    body: `Your data is in your own Google Cloud project. The website itself keeps nothing, so it can stop when nobody uses it and start again without losing anything.

| What | Where |
|---|---|
| Projects, cards, notes, the log and the list of conversations | The database, Firestore |
| Pictures, documents and the full conversations | The file storage, Cloud Storage |
| Keys and passwords the app needs | Secret Manager. Saved Git keys are encrypted |

### If you delete something

Almost everything goes to the **Bin** first: projects, boards, cards, notes, documents, rules and Drive files, also a file that a newer one replaced. You can put it back where it was. After 30 days the Bin removes it for good. The owner can change the number of days under **Settings → Files**. Pasted pictures and conversations are deleted at once.

A project that is removed for good takes everything that was kept for it along: its files, its prompt, requests nobody sent yet, the access you gave to guests, and what was deleted in it before and is still in the Bin. Conversations with Claude stay under **Sessions** until you remove them there.

### Download a backup

The Bin does not help if the dashboard itself is lost. An owner can download everything as one file and keep it somewhere else.

1. Open [Settings → Backup](/settings?tab=backup) and choose **Download backup**.
2. Leave the browser open until its list of downloads says that the file is finished. A large dashboard takes some minutes.
3. Check the file with the command on that page.

**You should see** "This backup is complete", and how many projects, cards and files it holds.

Passwords and keys are not in that file. **Download credentials file**, on the same page, puts them into a second file and locks it with a passphrase you choose. Without the passphrase nobody can open it.

Anyone who has the backup can read all of it, so keep it where only you can open it.

### Load a backup on your own Mac mini

A backup can start the dashboard on your own Mac mini, or take the place of one that is there already.

1. Copy the backup and the credentials file into **Downloads** on the Mac mini.
2. Open **Setup PhD Engineer** there. How you get it is in \`deploy/macmini/README.md\`.
3. On the first page, choose **With a backup that I downloaded**. Type the names of the two files and the passphrase. Go through the other pages and choose **Install**.
4. When it has finished, open the address it shows and sign in with your old password. Without the credentials file, the last lines say how you get in.
5. Open [Access → People](/access?tab=people) and [Guest Portal](/access?tab=guest). Everybody who had access on the day of the backup has it again. If you removed somebody since, remove them once more.
6. On each computer that uses \`phd\`, run \`phd login --url <address>\` with the new address. Then run \`phd link\` in the folder of each project.
7. Open [Settings → Cloud](/settings?tab=cloud) in the new dashboard. It shows whether everything works.

**You should see** "The backup is loaded" and a list that shows the same numbers for the file and for the Mac.

The whole file is checked before anything changes. If the Mac has a dashboard already, you type the word **replace** first. The backup then takes the place of all its data. Nothing is merged, and the old data is kept on the Mac.

### Automatic backups by Google Cloud

Google can also copy the database every day and keep earlier versions of the files. These copies stay in your Google Cloud project. The commands are in \`deploy/README.md\`. Google charges a little for this.`,
  },
  {
    id: "help",
    group: "Help",
    title: "When something goes wrong",
    body: `Start with \`phd doctor\` in the folder of your project. It checks each part and prints how to fix it.

| What you see | What to do |
|---|---|
| Terminal says \`phd\` is not found | Do step 4 under **Once for each computer** in [Connect a computer](/guide?section=connect). Then open a new Terminal window |
| **Git is required to link this project** | Terminal is in the wrong folder, or the project is not kept with Git yet. See **Once for each project folder** in [Connect a computer](/guide?section=connect) |
| The download command fails with 401 | It is older than 15 minutes. Reload [Connect](/connect) and copy it again |
| **Unauthorized** in Claude or Terminal | Run \`phd login\` with the address shown on [Connect](/connect) |
| **Device is offline** in Claude or Terminal | Someone chose **Mark offline** for this computer. Open [Devices](/devices) and choose **Resume device**. Signing in again does not help |
| Claude does not know the project | Run \`phd status\` in its folder. If it is not linked, run \`phd link\` and choose the existing project |
| Claude does not know the PhD Engineer skill | Run \`phd setup\` once on that computer |
| [Devices](/devices) still shows an old version | Run the first command from [Connect](/connect) on that computer, then restart Claude Code |
| **unknown option** in Terminal | \`phd\` on this computer is older than the instructions. Update it with the first command from [Connect](/connect), then try again |
| Conversations are missing here | Run \`phd sync\` in the project folder. Before that, \`phd status\` says how many are **not sent yet** |
| **diverged** in Terminal | One conversation went on in two places. \`phd sync\` prints how to keep this computer's lines, and how to keep the dashboard's |
| **The dashboard did not answer** when Claude Code starts | You are offline, or the server was asleep. Claude works with the copy on this computer. See [Your rules](/guide?section=sop), under **If the dashboard does not answer** |
| **The dashboard stopped answering after … files** | The files it counts are done. Check your connection and run the same command again. It goes on from there |
| **Background sync is off from now on** | An update ended a check that nobody had asked for. Rules and pages still arrive while you work. To have it back, see [Control background sync](/guide?section=sync) |
| The **Code** tab is old or empty | Run \`phd index\` and \`phd git\` in the project folder |
| A document shows a conflict | See [Control background sync](/guide?section=sync), under **If two copies differ** |
| **Not saved yet** beside a text | Your words are kept in this browser for 30 days, but the dashboard does not have them. Check the connection and save again |
| **Someone changed** a text **after you began** | Open **See the other text**. Then choose **Keep my text** and save, or **Use the other text** |
| **This project was deleted for good** when you save | Somebody deleted the project, and it left the Bin too. This page is an old copy of it. Copy the text you still need before you close it |
| A card, file or project is gone | Look in the [Bin](/bin) |
| **Could not be loaded**, or **The server cannot be reached** | Your work is still there. Check the internet connection. The page reads again by itself when the connection is back, or choose **Try again** |
| **Your sign-in has ended** | Choose **Sign in again**. You come back to the same page, and a longer text you had begun is still there |
| The website is slow or shows an error | The owner opens **Settings → Cloud**, which checks each part |

**Asking someone for help?** Send the exact message and what you did just before. Remove passwords, tokens and setup codes first.`,
  },
  {
    id: "tools",
    group: "Help",
    title: "For Claude: how to work here, and its tools",
    body: `This page is written for Claude. It is also useful if you want to know what Claude can do in this dashboard.

### The working loop

1. Start with \`phd_briefing\` or \`phd_project_context\`. Read the SOP, the open cards, the feedback and the memory before you touch code.
2. Put the work on the board first: one card in **Working on it**, with what, why and how to know it is right.
3. Log each step with \`phd_log\`: the request in the person's words, then what was done and why.
4. Save what the code cannot tell with \`phd_add_memory\`.
5. Move the card to **Testing** with what you ran, then to **UAT** with how to check it. Name the lane you saw it in as \`from\`. Never move a card to **Done**.

If this session ended now, the next one should be able to continue from the board, the log and the memory alone.

### The tools

A token with **read** scope sees only the read tools. Nothing that manages access (tokens, people, settings) is a tool.

- **Start here:** \`phd_briefing\`, \`phd_project_context\`, \`phd_guide\`, \`phd_health\`, \`phd_resolve_ref\`.
- **Find anything:** \`phd_search\`. Use it before you ask a person where something is.
- **Projects:** \`phd_list_projects\`, \`phd_get_project\`, \`phd_create_project\`, \`phd_update_project\`, \`phd_connections\`, \`phd_connect_app\`.
- **Board:** \`phd_list_boards\`, \`phd_get_board\`, \`phd_get_card\`, \`phd_card_history\`, \`phd_create_board\`, \`phd_add_card\`, \`phd_update_card\`, \`phd_move_card\`, \`phd_card_feedback\`.
- **SOP, prompt, memory, log:** \`phd_list_sop\`, \`phd_add_sop\`, \`phd_update_sop\`, \`phd_work_prompt\`, \`phd_set_work_prompt\`, \`phd_list_memory\`, \`phd_add_memory\`, \`phd_delete_memory\`, \`phd_revive_memory\`, \`phd_list_log\`, \`phd_log\`, \`phd_add_roadmap\`.
- **Docs and stack:** \`phd_list_docs\`, \`phd_add_doc\`, \`phd_set_feature_docs\`, \`phd_list_cheatsheets\`, \`phd_set_cheatsheet\`, \`phd_resources\`, \`phd_resource_doc\`, \`phd_add_resource\`, \`phd_set_resource_doc\`.
- **Files, assets, Drive:** \`phd_list_files\`, \`phd_delete_files\`, \`phd_list_assets\`, \`phd_list_folders\`, \`phd_add_folder\`, \`phd_set_icon\`, \`phd_tag_asset\`, \`phd_set_palette\`, \`phd_list_drive\`, \`phd_search_drive\`, \`phd_drive_folder\`, \`phd_add_drive_doc\`.
- **App global skills:** \`phd_list_skills\`, \`phd_get_skill\`, \`phd_read_skill_file\`, \`phd_search_skill\`, \`phd_publish_skill\`, which saves an update request that waits for the owner. Only published versions are served.
- **Sessions:** \`phd_list_sessions\`, \`phd_get_session\`.
- **Git:** \`phd_git_status\`, \`phd_git_prs\`, \`phd_git_create_pr\`, \`phd_git_merge_pr\`. Merging is the person's call.
- **On this computer, from the agent:** \`phd_index_project\`, \`phd_git_sync\`, \`phd_sync_session\`, and \`phd_save_skill\`, which writes a skill in this computer's skills folder and sends it to the library, where it waits for the owner.

A project is named by its id or its reference (\`#proj3\`), a card by its id or \`#card12\`, and a lane by its title.

To link a folder without questions, run \`phd link --project <reference>\`, or \`phd link --create "<name>"\` for a new project.

### When a call is refused, or no answer comes

- **A person moved the card or changed the text while you worked.** Your move or edit is refused and nothing of theirs is lost. The answer says where the card is, or holds the present text and its version. Put your change into that text and send the call again.
- **No answer came.** The dashboard may have carried the call out all the same. If it adds something, send exactly the same call again within 10 minutes: it counts once. If it moves or edits, read the card or the SOP first.

### What a person can add to a conversation

- **Attach** the guide (\`phd://guide\`), a project's brief (\`phd://projects/<id>/brief\`), a published skill (\`phd://skills/<name>\`) or one of its files (\`phd://skills/<name>/<path>\`).
- **Start** a prompt: \`use_skill\` loads a skill, \`start_work\` loads a project's brief, and \`write_skill\` has Claude research a missing skill and propose it.

### The skill standard

A skill has a \`SKILL.md\` with a name and a description, an \`index.md\` that lists every topic when it is large, one topic a file under \`topics/\`, and a beginner's guide under \`learn/\`. It has no pre-approved tools, hooks or commands on load unless meant, no secrets, and a note that says what changed and where it came from.`,
  },
];

/** The words of a section without its pictures: they are for people, and Claude would read an address that it cannot open. */
export const guideWords = (body: string): string => body.replace(/^!\[[^\]\n]*\]\(\/guide\/[^)\n]*\)\n*/gm, "").trimEnd();

/** One combined markdown document (for Claude to read the whole guide at once). */
export const guideMarkdown = (): string =>
  GUIDE.map((s) => `# ${s.title}\n\n${guideWords(s.body)}`).join("\n\n---\n\n");
