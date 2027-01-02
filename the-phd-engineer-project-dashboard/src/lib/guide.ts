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

Press the picture to see it large.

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
    body: `Follow the steps in order. The first three need only a browser. Press a picture to see it large.

### 1. Make a project

A project keeps the work, rules and documents of one job together.

1. Open [Projects](/projects) and choose **New project**.
2. Type a **Name**, such as My website. If you are not sure about the other fields, leave them as they are.
3. Choose **Create project**.

![The window New project with the name My website typed in](/guide/new-project.webp)

**You should see** the page of your new project. It already has a board and a starter list of rules.

### 2. Write down one piece of work

1. Open the **Board** tab of the project.
2. At the bottom of **To do**, choose **Add card**.
3. Type what you want, such as Add a Contact button.
4. Choose **No type** and pick **Task** for new work, or **Bug** for something that is broken.
5. Choose **Add card**.

![The Board tab of a new project, with Add card at the bottom of To do](/guide/add-card.webp)

![The form of a new card, with a title, the type Task and the button Add card](/guide/card-form.webp)

**You should see** your card in the **To do** column. The form stays open for the next card. **Cancel** closes it.

Now say how you will know that the result is right. Claude reads this before it starts.

1. Choose the card to open it.
2. Under **Description**, choose **Add description**.
3. Write what should happen, such as: pressing Contact opens the contact form.
4. Choose **Save description**.
5. Close the card with the cross at the top.

### 3. Read the rules Claude will follow

Open the **SOP** tab. It lists the steps Claude follows for every change. Edit or remove what does not fit your project. [Your rules](/guide?section=sop) shows how.

### 4. Connect the computer where you use Claude Code

Follow [Connect a computer](/guide?section=connect). You do this once for each computer. Skip it if you only want to use the website.

### 5. Ask Claude to start

1. On that computer, open Terminal in the folder of your project, as you did in [Connect a computer](/guide?section=connect).
2. Type \`claude\` and press Return. Claude Code starts.
3. Type a request in your own words, such as "Work on the first card in To do", and press Return.

**You should see** the card move to **Working on it** on the board. If the board is open already, choose **Refresh**. The conversation appears in [Sessions](/sessions).

### 6. Check the result

When the card reaches the **UAT** column, it is your turn.

1. Open the card.
2. Scroll down to **History** and read the note from Claude. It says how to check the result.
3. Try the result.
4. If it is right, choose **Accept**. The card moves to **Done**, and you are finished.
5. If it is not, write what is wrong in the box under **Review**.
6. Choose **Request rework**. The card goes back to **Working on it**.
7. In Terminal, ask Claude to go on. It reads your note first.

![A card in UAT, with the box under Review, its buttons and the note from Claude under History](/guide/check-card.webp)`,
  },
  {
    id: "words",
    group: "Start here",
    title: "Words you will see",
    body: `Look here when you meet a word you do not know. The picture shows three that you meet first.

![The board of a project, with one of its lanes and one of its cards framed](/guide/board-words.webp)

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
| **Simulator, emulator** | A phone in a window on your computer, to try a mobile app. |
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
    body: `The board shows what is waiting, what Claude is doing and what needs your check. Each card is one piece of work. Open a project in [Projects](/projects) and choose the **Board** tab.

| Column | What it means | Whose turn |
|---|---|---|
| **To do** | Waiting to be started | Yours or Claude's |
| **Working on it** | Being done now, one card at a time | Claude |
| **Testing** | Done, and being tried | Claude |
| **UAT** | Ready for you to check | You |
| **Done** | You accepted it | Nobody |

![A board with its five columns. One card waits in UAT for your check.](/guide/board.webp)

Press the picture to see it large.

### Add a card

1. Open the **Board** tab of the project.
2. At the bottom of a column, choose **Add card**.
3. Type a title that says what you want.
4. Choose **No type** and pick **Task** for new work, or **Bug** for something that is broken.
5. Choose **Add card**.

![The form of a new card, with a title, the type Task and the button Add card](/guide/card-form.webp)

Then open the card, choose **Add description**, write what should happen when it is finished and choose **Save description**. You can also ask Claude to add a card.

### Check finished work

1. Open a card in **UAT**.
2. Scroll down to **History** and read the note from Claude. It says how to check the result.
3. Try the result.
4. If it is right, choose **Accept**. The card moves to **Done**. Only you can do this.
5. If something is wrong, write what it is in the box under **Review**.
6. Choose **Request rework**. The card goes back to **Working on it**, and Claude sees your words with the next message you send it.

![A card in UAT, with the box under Review, its buttons and the note from Claude under History](/guide/check-card.webp)

### See who did something

1. Open the card and scroll down to **History**.
2. Look at the right end of a line. It says who did it, and when.

![The History of a card, with You, Claude and the name of a colleague at the right](/guide/who-did-it.webp)

**You** is what you did yourself, and a colleague is shown by name. **A person** means that the dashboard does not know who it was: it keeps that since 28 December 2026. **Home**, **Activity**, **Memory**, the **Bin**, the **Drive** and **Files** say it in the same way.

### Good to know

- An open board does not change by itself when Claude works on it. Switch to another tab or app and come back, or choose **Refresh**. Your search and filters stay as they are.
- What you type in a card stays in your browser until you save it, also when you close the card or lose the connection. Open the card again to save it. **Discard** throws it away. If somebody deletes the card, restore it from the **Bin**: your words are still in it.
- **All**, **Tasks** and **Bugs** count the cards in **To do**, **Working on it** and **Testing**. Cards in **UAT** and **Done** are still there and can be searched.
- The **History** of a card shows each move, who made it and why.
- Every card has a short name such as \`#card12\`, and every project one such as \`#proj3\`. You can use them when you write to Claude.
- Drag a card to move it. With the keyboard, press **Space** on a card, use the arrow keys and press **Space** again. **Esc** puts it back.
- On a phone, swipe sideways to see the other columns. To move a card, press the two arrows on it and pick a column.
- On a Frappe bench, one board serves all apps. Each card names its app, and the picker above the columns shows one app at a time.`,
  },
  {
    id: "sop",
    group: "Every day",
    title: "Your rules, and how Claude remembers them",
    body: `You write your rules once, in the **SOP** tab of a project. Claude then gets them at every start, so you do not have to repeat them. The SOP is a list of steps, and each step is one rule. A new project already has some rules, so your list is longer than the one in the pictures.

### Add a rule

1. Open the project and choose **SOP**.
2. Scroll down to **New step**, below the last rule. Type your rule as an instruction, such as "Run the tests before you say it is finished."
3. Choose **Add step**. The two small boxes above it can stay empty.

![The SOP tab of a project, with a new rule typed into the box New step](/guide/sop-add-step.webp)

**You should see** your rule at the end of the list. Claude follows it from its next conversation on, on each computer where the project is linked.

### Change or remove a rule

1. To change a rule, choose the pencil beside it.
2. Change the words and choose **Save step**.
3. To remove a rule, choose the bin beside it, then **Delete**.

![The list of rules, with a pencil and a bin at the right end of each rule](/guide/sop-edit-step.webp)

Claude can add and change rules too. They show when you come back to this page from another tab or app after more than half a minute. A rule that you are changing stays as you are writing it until you choose **Save step** or **Cancel**.

Above the list, open **Always included in Claude's instructions** to see the rules that every project has, such as keeping the documentation up to date.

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

### Find a conversation

1. Choose **Sessions** in the menu on the left. On a phone, the three lines at the top open the menu.
2. Type a word into **Search sessions**. The search looks at the name, the first question, the folder and the computer. **Starred only** shows the ones you gave a star.
3. Choose the conversation.

![The Sessions page, with the search box and Starred only above the list of conversations](/guide/sessions-find.webp)

**You should see** what you wrote and what Claude answered. What you wrote while Claude was still working stands there too, and so do your answers to its questions. A conversation from 28 December 2026 or earlier can lack them. In a long conversation, **Go to the latest turn** takes you to its end. Pictures that you pasted into Claude Code are there too, and in **Files**.

**Not in Projects** beside a conversation means that its folder has no project, or that the project was deleted. You can read the conversation as before.

### Give a conversation a name

1. Open the conversation and choose the three dots at the top.
2. Choose **Rename**. Type a name, then choose **Save**.

![An open conversation, with Rename in the menu behind the three dots](/guide/session-rename.webp)

**You should see** the new name here, in the list and on **Home**. The star at the top marks a conversation that you need often. If you give no name, you see the one from Claude Code, such as after \`/rename\`. **Delete session** removes the copy here, and the conversation on your computer stays.

### Open an earlier conversation again

Claude Code keeps your conversations on the computer, in many folders. \`phd sessions\` shows all of them in one list, also those that are not in the dashboard. It works without the internet.

1. Open Terminal. Any folder will do.
2. Run \`phd sessions\`. Each conversation has its name, its folder and its ID.
3. Type the number of the conversation and press Return. To search, type a word of its name instead.

![Terminal after phd sessions, with three conversations, their folders and IDs, and the question for a number](/guide/sessions-list.webp)

**You should see** Claude Code open with that conversation, in the folder where it began. Run \`phd sessions open\` to go straight to the latest one.

**Another Claude account?** Sign in to Claude Code with it as usual. The conversations belong to the computer, so the list stays the same and you can continue each of them.

**Give it a name or a star in Terminal.** Type the old name and the new one, each in quotes:

\`\`\`
phd sessions name "OLD NAME" "NEW NAME"
phd sessions star "NEW NAME"
\`\`\`

A conversation that is saved here shows both here too. Claude Code shows the name when you open the conversation.

**From this site.** Open the conversation here. The box below the title shows its ID, its folder and the command that continues it. Choose **Copy command**, paste it into Terminal and press Return.

![An open conversation, with the box that shows the session ID, the folder and the command to copy](/guide/session-continue.webp)

**It says "unknown command"?** \`phd\` on this computer is an older one. Open [Connect](/connect) and update it, then try again.

Claude Code deletes a conversation that you did not use for 30 days. One that is saved here stays, and \`phd sessions open "NAME"\` brings it back.

### Continue on another computer

First [connect the other computer](/guide?section=connect) and link the folder of the same project there.

1. On the first computer, run \`phd sessions\`. Look for **saved** below the conversation. If it says **not saved yet**, run \`phd sessions send "NAME"\`, with the name of the conversation in place of NAME.
2. On the other computer, open Terminal and run \`phd sessions --cloud\`. It lists your conversations from all your computers.
3. Type the number of the conversation and press Return.

![Terminal after phd sessions --cloud, with a conversation from the Office Mac that is brought here and opened](/guide/sessions-cloud.webp)

**You should see** Claude Code open with the earlier conversation, in the folder of the same project on this computer. You can continue only your own conversations. Nothing on this computer is overwritten. The files of the project do not come along: bring them with Git.

**Back on the first computer,** open the conversation with \`phd sessions\` again. The part from the other computer comes first. Do not work in the same conversation on two computers at once.

### If you worked without a connection

A conversation that ended without a connection is sent later. It goes by itself when you next start Claude Code in a linked folder. To send it at once, run \`phd sync\` in the project folder. While something waits, \`phd status\` says that it is **not sent yet**.

Do this within 30 days. After that, Claude Code deletes its own conversation files.

### If a conversation is not saved

A conversation belongs to the folder in which you started Claude Code. If that folder has no project, the conversation stays on your computer. When Claude then works in the folder of a project, Claude Code says so under your question, once a day.

![A line below a question in Claude Code says that this conversation is not saved, because Claude was started in the folder My product, which has no project](/guide/session-not-saved.webp)

Do you want to keep the conversations of that folder here? Then give it a project.

1. Open Terminal in the folder that the line names. On a Mac, type \`cd\` and a space, drag the folder from Finder into Terminal and press Return.
2. Type the command that the line names and press Return. It is \`phd link --all\` for a folder with several services in it, and \`phd link\` for any other.
3. Read what Terminal shows, and answer it. After \`phd link --all\`, type \`y\` and press Return.
4. Go back to Claude Code and ask your next question.

**You should see** the whole conversation in [Sessions](/sessions), in the project of that folder.

Is the folder private? Then do nothing. Its conversations stay on your computer.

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

1. Open [Drive](/drive). If there is no folder for your files yet, make it with **New folder**.
2. Open the folder: select its name.
3. Choose **Upload** and pick the files. Or drag them from your computer onto the page.
4. If a file with the same name is there already, choose **Replace**, **Keep both** or **Cancel**. Nothing is sent before you answer.

![An open folder in the Drive with three files and the button Upload](/guide/drive-upload.webp)

**You should see** "Uploaded 1 file to", then the name of the folder. A file that you replaced is in the **Bin**.

A logo or an icon goes to its project. Open the project and choose **Files** in the row below its name. On a phone, swipe that row sideways to find it. Then choose **Assets** beside **Attachments**, and **Choose files**.

To put a picture in a text, drop it into the editor, paste it or choose **Insert image**. Save the page after the picture appears. In a saved text, press the picture to see it large.

### Remove pictures that nothing uses

1. Open [Files](/files). It lists every upload with its size, who added it and where it is used.
2. Tick **Unused only**. This takes some seconds, because the dashboard looks through everything ever written.
3. Tick each file that you do not need.
4. Choose **Delete 1 file**. The button counts the files you ticked. Then confirm.

![The list of files that nothing uses, with one ticked and the button Delete 1 file](/guide/files-unused.webp)

- If a card or note still shows a file, you see where before you confirm. If you go on, the picture is missing there.
- Assets and Drive files go to the **Bin** first, so you can bring them back. Pasted pictures do not. They are deleted for good.
- Pasted pictures that nothing uses are also removed by themselves, after 30 days. The owner can change the number of days under **Settings → Files**.`,
  },
  {
    id: "sharing",
    group: "Every day",
    title: "Read, download and share documents",
    body: `### Read a document

1. Open a project and choose **Knowledge → Docs**. The pages are below the box **Project sync**.
2. The menu above the list says **For developers**. For the pages that users read, open it and choose **For users**.
3. Select a folder to open it, then select a page. **Expand all** opens every folder.
4. To find a page, type part of its title or folder in **Search pages**.

![The user pages of a project, with the folder Orders open and one of its pages shown](/guide/docs-read.webp)

On a phone, swipe the row below the name of the project sideways to find **Knowledge**.

The button with two arrows beside a text shows it on the full screen, in a narrow column that is easier to read. Press Escape to go back.

The list follows the folders in \`phd documentation\` on your computer. \`README.md\` comes first. Start file names with \`01-\`, \`02-\` to choose the order. On a Frappe bench, keep one folder for each app.

### Download the documents

Choose **Download ZIP** on the same page. Extract the ZIP before you open a page, so the pictures show.

### Let someone read without joining

A guest can read what you share and nothing else. Only the owner can share.

1. Choose **Share docs** under **Knowledge → Docs**, **Share project** at the top of a project, or **Share folder** in an open **Drive** folder. To share one page, open that page first.
2. Type the exact email address of the person's Google account.
3. For documents, open **Pages to share** and choose **Only this page**, **User documentation**, **Developer documentation** or **Both audiences**. The last three include pages you add later.
4. Choose **Grant view access**. The person now stands below, under **People with access**.
5. Choose **Copy link** beside the person, and send the link yourself.

![The window Share docs with an email address, the pages to share, and one reader with Copy link](/guide/share-docs.webp)

If the window says **Enable Google sign-in to share**, open **Access → Sign-in**. It says there how to turn Google on.

The guest opens the link, or chooses **Open Guest Portal** on the sign-in page, and signs in with that Google account.

To stop sharing, open **Access → Guest Portal**, choose **Revoke** beside the link and confirm with **Revoke**. The guest cannot open that link any more, but may have kept a copy of what they already saw. Each link is separate, so revoke every link this person has, also one for a folder above. A member of the workspace keeps their own access.

A shared project shows its name, description, columns and card titles. A shared folder includes everything inside it, also what you add later.`,
  },
  {
    id: "search",
    group: "Every day",
    title: "Find anything",
    body: `One box searches projects, boards, cards, notes, documents, rules, memory, conversations, computers, skills and the names of files in **Drive**.

1. Choose **Search** at the top of the menu, or press **Cmd K** on a Mac and **Ctrl K** on another computer. On a phone, use the magnifier at the top.
2. Type a few words. Each word you add makes the list shorter. Capital letters do not matter, but spelling does.
3. Select a result to open it, or use the arrow keys and Enter. Esc closes the box.

![The search box with the word opening, and the document, file, card and conversation it found](/guide/search-box.webp)

A document opens at once, a note opens the list of notes.

- **Type a short name** such as \`#card12\` to go straight to that card.
- **Leave the box empty** to see what you last opened from it, and every page of the app.

Search does not look inside files, inside the text of conversations, in the log or in the **Bin**. Look for a conversation by its name or first question. For assets and pasted pictures, use the search on [Files](/files).

If a part could not be searched, the box says so.`,
  },
  {
    id: "skills",
    group: "Every day",
    title: "Skills: teach Claude a subject",
    body: `A **skill** is a folder of instructions that Claude reads when a task needs it, such as how your company writes reports. Keep skills on the [Skills](/skills) page and Claude can use them in every project.

### Add a skill

1. Open [Skills](/skills) and choose **Add skill**.
2. Pick your folder with **Choose a folder**, or drop a folder or a ZIP on the box. If it has no file named \`SKILL.md\`, one is made for you.
3. Check **Skill name** and the number of files. A folder that has a \`SKILL.md\` brings its own name.
4. Choose **Add skill**. Keep the tab open until the upload is finished.

![The window Add a skill after a folder was picked, with its name and its three files](/guide/skill-add.webp)

**You should see** the page of your skill. A skill from the owner is published at once, unless a safety check needs a look. A skill from anyone else waits until the owner chooses **Publish**. Claude can use it after that.

**Download template** gives you the files to fill in for a new skill.

### Use a skill

Claude sees the list of published skills and opens the one a task needs. To ask for one by name, open the **Prompt** tab of a project and scroll down to **2. Request**. Type \`//\` there and choose the skill.

The skills Claude used in a project are listed in the same tab, under **Skills used in this project**, and the prompt tells Claude to read them before the next work. Choose **Remove** if one does not belong there. **Add back** brings it back.

If a skill is missing, Claude says so and offers to write it.

### Approve changes

A skill sent by Claude, by a computer or by a team member waits for the owner. Nobody else can publish it.

1. Open [Skills](/skills) and choose **Update requests**.
2. Choose **Review** and read what changed.
3. Choose **Publish**, there or in the list.

![The list of update requests, with Review, Reject and Publish beside each one](/guide/skill-publish.webp)

**You should see** the request leave the list. **Reject** turns it down. When several requests wait, **Update all** publishes those that passed every safety check. The others have to be opened one by one.

### Put skills on your computers

1. As the owner, open [Skills](/skills).
2. Mark the skills.
3. Choose **Enable auto-sync**.
4. On each [connected computer](/guide?section=connect), open Terminal and run \`phd skills auto on\` in any folder.

![Two marked skills, with Enable auto-sync above the list](/guide/skills-auto-sync.webp)

**You should see** the word **Auto-sync** beside the skills, and the skills in Claude Code the next time it starts. **Disable auto-sync** stops new versions and keeps the copies.

### Good to know

- Every version is kept. To go back, open the skill, scroll down to **Versions** and choose **Go back to this** beside the older one.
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

A **yellow line** in the answer names what was too much to send, and why. Everything else was sent, and your files are as they were.

To say what a project is built on, open **Overview → Edit → Built on** and tick every item that applies. A Frappe bench has a section of its own: [A Frappe bench and all its apps](/guide?section=frappe).`,
  },
  {
    id: "connect",
    group: "Your computers",
    title: "Connect a computer",
    body: `Connect a computer if you use Claude Code on it. A small helper program, \`phd\`, then gives Claude your rules and sends the conversations here. Some pages call it the **agent**.

**Only using the website?** Skip this page. **Already connected?** Run \`phd status\` in the folder of your project. If it names the right project and \`phd doctor\` says **All good**, you are finished.

### Before you start

You need a Mac or a Linux computer with Claude Code, Git and Node.js 18 or newer. Node.js is a free program that the helper needs.

1. Open Terminal. On a Mac, press Command and Space, type Terminal and press Return.
2. Type \`node --version\` and press Return. A number such as \`v22.1.0\` is right.
3. Do the same with \`git --version\` and with \`claude --version\`.

If Terminal says **command not found**, install that program first. Node.js comes from [nodejs.org](https://nodejs.org). Then open a new Terminal window and check again.

### Once for each computer

Open [Connect](/connect) on that computer. Each command there is in a grey box, and the button at its right end copies it. Paste it into Terminal and press Return. Any folder will do.

1. Run the command under **Download and install on macOS or Linux**. It ends with a line such as **phd 0.3.10 is installed**. The two commands in that line are steps 3 and 4. The command is private and works for 15 minutes. Reload the page for a new one.
2. Run the command under **Keep phd available in every new Terminal window**. It says nothing, and that is right. On Linux, write \`~/.bashrc\` in place of \`~/.zshrc\`.
3. Run the command under **Sign in to this dashboard**. The page **Approve a device** opens in your browser. Check that it shows the same code as Terminal, then choose **Approve**.
4. Run the command under **Set up Claude Code**. It adds the rules, the dashboard tools and the PhD Engineer skill to Claude Code.

![The page Connect with its four commands and the copy button of each](/guide/connect-commands.webp)

**You should see** the computer in [Devices](/devices).

You do not need to copy the PhD Engineer repository to the computer. **Install from an existing local copy** on Connect is only for people who already have it.

### Once for each project folder

1. Open Terminal in the folder of your project. On a Mac, type \`cd\` and a space, drag the folder from Finder into Terminal and press Return.
2. Run \`git status\`. If it says **not a git repository**, this may be the wrong folder. For a project you got from GitHub, open the folder that came from there. Only for a brand-new project, run \`git init\` here.
3. Run \`phd link\`. Type the number that stands in front of your project and press Return. Type \`n\` only to make a new project.
4. Run \`phd doctor\`.

![Terminal with git status and phd link, where 3 was typed for the project My website](/guide/link-folder.webp)

**You should see** the words **All good** at the end. Open a new Claude Code conversation in that folder.

**Took the wrong project?** In the list in Terminal, each project has a short name behind it, such as **#proj1**. In the same folder, run \`phd link --project proj1\` with the short name of the right one.

**Linked a folder by mistake?** In that folder, run \`phd unlink\`. It asks what happens with the project, and your files stay as they are. [Several services in one folder](/guide?section=services) explains the answers, under **Take out a project that was linked by mistake**.

If the project's files are not on this computer yet, get them with Git first. You can link the same project on several computers. A backend, a website and apps side by side in one folder? Read [Several services in one folder](/guide?section=services) first. For Frappe, read [A Frappe bench and all its apps](/guide?section=frappe).

### Update a computer

The website gets its updates for you. When you come back to an open tab, it checks for a new version. If you see **Dashboard update available**, save your work and choose **Reload dashboard**.

The helper is updated by you.

1. In [Devices](/devices), look for **Update to** beside a computer.
2. On that computer, open [Connect](/connect#agent), copy the first command again and run it in Terminal. Any folder will do.
3. Restart Claude Code.

![Devices, where Office Mac has a link that begins with Update to](/guide/devices-update.webp)

**You should see** a line such as \`skill: 0.3.9 → 0.3.10\`. The PhD Engineer skill in Claude Code is updated too. Your sign-in and linked projects stay as they are, and background sync if you switched it on yourself.

**Do you want another name for a computer?** In [Devices](/devices), choose **Rename** beside it. Type a name, then choose **Save**. The name stays, also after an update.

**Did Terminal say "Background sync is off from now on"?** Older versions looked for changes every minute, also where nobody had asked for it. That has ended. New rules and pages still arrive while you work in Claude Code. If you want the regular check, [switch it on](/guide?section=sync).

### A new computer and the PhD Engineer skill

The skill teaches Claude the working method. \`phd setup\` installs it, so there is nothing extra to do. To have the skill on a computer that should not send anything here, open [Connect](/connect#agent), choose **Optional · Only the skill, without the agent** and run the command there.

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

3. Read the list. To give a project another name or to leave a folder out, type its number, press Return and answer the question. A name can have 200 characters. If a folder has a longer one, a line below the list says how it is cut.
4. Type \`y\` and press Return.

![Terminal lists the services of My product and asks whether to go on](/guide/link-all-plan.webp)

**You should see** a check mark beside each service, and the address of a page with all of them.

![Three services and the master folder have a project now, and the desktop app is left out](/guide/link-all-done.webp)

The master folder has a project too. Use it for work that concerns several services.

If Terminal says \`unknown option --all\`, \`phd\` on this computer is an older one. Open [Connect](/connect) and update it.

### Add a service later

Your product is linked, and one more service comes. Run the same command again. It links the new folder and changes nothing in the others.

1. Open Terminal in the master folder.
2. Put the folder of the new service beside the others, for example in Finder. Is it only on GitHub? Then run a line like this one, with the login name of its account before the \`@\`. When Git asks for a password, paste the token of that account and press Return.

   \`\`\`
   git clone https://demo-work@github.com/demo-work/booking.git
   \`\`\`

3. Run this line.

   \`\`\`
   phd link --all
   \`\`\`

4. Read the list. The new folder has the words **a new project** beside it, and the others **is linked to**.
5. Type \`y\` and press Return.

![Terminal lists five services: booking gets a new project, and the others are linked already](/guide/service-later-plan.webp)

**You should see** the words **new project** beside the new service.

![Every service has a check mark, and beside booking stands new project](/guide/service-later-done.webp)

To see it in the dashboard, open the project of the master folder and choose **Overview**. The new service has a row under **Connected projects**.

![The table of the services of My product with a row for booking and its button Choose account](/guide/service-later-table.webp)

| What comes next | What to do |
|---|---|
| The new service needs its GitHub account | Follow **The GitHub account on this computer**, then **The GitHub account in the dashboard**. Do it for this one folder |
| The list says **it has no Git repository of its own** beside the new folder | Make one for it first. **Give a folder its own repository** below shows how, and its last step is this command again |

**If you forget it**, Claude Code says so when it starts, once a day.

![A line below the word claude says that booking is new in My product and is not linked on this computer yet](/guide/service-later-line.webp)

Until you run the command, Claude works in the new folder with the rules of the master folder. Its cards and notes go to the project of the master folder and stay there. You do not want a project for this folder? Run the command and answer \`n\`. Then the line does not come back. When you run the command again later, the list shows this folder as **a new project** once more. Before you answer \`y\`, type its number and then \`-\` to leave it out.

| When something changes | What to do |
|---|---|
| A service gets another name, or another place in the master folder | Run \`phd link --all\` once, so that the dashboard knows the new place. The service keeps its project |
| You no longer need a service | Take it out as the next part shows. Answer **2** keeps its cards and notes. Then move its folder to the Trash |
| A Frappe bench gets one more app | Nothing. The app shows by itself after the next answer of Claude: [A Frappe bench and all its apps](/guide?section=frappe) |

### Take out a project that was linked by mistake

\`phd link --all\` links every service in the folder. Is one among them that does not belong to the product, such as an old copy of the website? Take it out again with one command. Your files stay as they are.

1. Open Terminal in the master folder.
2. Type this line and press Return. It shows which folders are linked.

   \`\`\`
   phd unlink
   \`\`\`

3. Type the number of the folder and press Return. For several folders, type a space between the numbers.
4. Terminal asks what happens with the project. Type the number of your answer and press Return.
5. Read what will be removed. Type \`y\` and press Return.

If you run it in the folder itself, it does not ask which one.

| Answer | What goes | What stays |
|---|---|---|
| **1** It was a mistake | The link of the folder, and the project. It moves to the Bin, for everybody | Your files |
| **2** Keep the project | The link of the folder, and for everybody the connection with the other projects | The project with its cards and notes, and your files |
| **3** Only this computer | The link of the folder on this computer | Everything in the dashboard, and your files |

![Terminal lists the linked folders of My product, asks which one to unlink and what happens with its project](/guide/unlink-choose.webp)

**You should see** a check mark and the word **unlinked** beside the folder.

![Terminal says what will be removed, and then that the folder old website is unlinked](/guide/unlink-done.webp)

**Is an answer missing?** Answer 1 is not there when somebody worked in the project, or when another computer has it too. You can still delete the project in the dashboard. Answer 2 is not there when the project is not connected with others.

If Terminal says \`unknown command: unlink\`, \`phd\` on this computer is an older one. Open [Connect](/connect) and update it.

**You can do it in the dashboard too**, for example when the project holds work, or when its computer is not at hand.

1. Open the project of the master folder and choose **Overview**. Go down to **Connected projects**.
2. Choose **Disconnect projects**.
3. Tick the project. The line below its name says what is in it.
4. Choose **Keep the project**, or **Delete the project too**.
5. Choose the button below. It says what it does, such as **Disconnect project**.

![The window Disconnect projects, where My product old website is ticked and Keep the project is chosen](/guide/disconnect-choose.webp)

The folder on the computer is still linked. The window names it and has the command that unlinks it. It closes by itself when no computer has the folder.

1. Choose **Copy command** beside the folder.
2. On that computer, paste the line into Terminal and press Return.
3. Type \`y\` and press Return. A check mark says that the folder is **unlinked**.
4. Back in the dashboard, choose **Close**.

![The window names the folder of My product old website on Home Mac, with the button Copy command](/guide/disconnect-command.webp)

**You should see** that the project is gone from the table.

**Was it the wrong one?** It comes back with everything that was in it.

1. Did you delete its project too? Open [Bin](/bin) and choose **Restore** beside it.
2. Open Terminal in the master folder and run \`phd link --all\`.
3. Type the number of the folder and press Return. The list now shows it with its project.
4. Type \`y\` and press Return.

Is its computer not at hand? Then open **Connected projects** in the dashboard and choose **Connect a project**. Choose it in the list, then choose **Connect**. A project that you restored from the Bin is connected again by itself.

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

**Did the service share the repository of the master folder before?** Then take it out there. Run this in the master folder. It is one command, so copy both lines. Put a name with a space in quotes, such as \`"mobile app"\`. Git writes \`rm\` beside each file, and yet nothing is deleted from this computer.

\`\`\`
git rm -r --cached backend &&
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

A line below a service says what is missing there and what to do, for example when a computer uses another account. After a change on the computer, run \`phd git\` in that folder, and the table shows it. The master folder can stay without an address and without an account. Its row says **None needed**.

### What the services share

Does the website ask the backend who is signed in? Do the apps use the names that the backend gives to the fields of an order? Write it down once. Claude reads it in each of these projects, before it changes something that the others depend on.

1. Open one of the projects and choose **Overview**. Go down to **Connected projects**.
2. Below the table, under **What they share**, choose **Write what they share**.
3. Write it in your own words. One line for each thing is enough.
4. Choose **Save text**.

![The text about My product with the number 3, and the button Save text with the number 4](/guide/services-share.webp)

**You should see** your text below the table, in every project of the group. It is one text for all of them. To change it, choose **Edit** below it. If somebody else changed it while you wrote, the page shows both texts and asks which one to keep.

### Where to start Claude Code

| You want to | Start Claude Code in |
|---|---|
| Change one service | The folder of that service. Claude gets its rules, its board and its notes |
| Change several services together | The master folder. Write the card on the board of **My product** and name the services in it |

Claude knows the other services and tells you when a change here needs one there. If Claude wants to send code with another account than you chose, Claude Code asks you first and names both.

A **branch** is a separate line of work in one repository. Do you work on one that began before you linked the service? There is nothing to do. The service keeps its project there too.

### Later

- **Which account does each folder use?** Run \`phd git account --all\` in the master folder.
- **Another computer.** Get \`phd\` there from [Connect](/connect), and make a folder with the same name as the master folder. Download each service into it with a line like the one below, and paste the token when Git asks for a password. Then run \`phd link --all\`. It finds the projects you have and makes none twice.

\`\`\`
git clone https://demo-work@github.com/demo-work/backend.git
\`\`\`

A Frappe bench is a master folder too, with steps of its own: [A Frappe bench and all its apps](/guide?section=frappe). Does a mobile app use one of its apps? Then follow [A mobile app with a Frappe app behind it](/guide?section=mobile).`,
  },
  {
    id: "frappe",
    group: "Your computers",
    title: "A Frappe bench and all its apps",
    body: `A **bench** is the folder in which Frappe keeps everything on one computer: your apps, your sites and their settings. This page is for you if you have your own apps on Frappe, or want to begin with one. You do not have to be a developer. Do one step after the other.

**At the end** you have one project here for the whole bench, and one board on which each card names its app. Each of your apps has its own GitHub account, its own rules and its own notes for Claude.

| Word | What it means |
|---|---|
| **App** | A program that runs on Frappe. Each app has its own folder inside the folder \`apps\` |
| **Your own app** | An app that you or your team write. On this page they are \`sales_app\` and \`hr_tools\` |
| **Stock app** | An app from the makers of Frappe, such as \`frappe\` or \`erpnext\`. Claude reads it and never changes it |
| **Site** | What people open in the browser. It has its own data and uses the apps that you put on it |
| **Git** and **GitHub** | Git is the program on your computer that keeps every saved version of an app. GitHub is the website it sends them to |
| **Repository** | The place on GitHub that keeps every saved version of one app |
| **Account** | The name you sign in to GitHub with |
| **Token** | A password for programs. It opens only what you allow on GitHub |

Write your own names in place of \`frappe-bench\`, \`shop.localhost\`, \`sales_app\`, \`hr_tools\`, \`demo-work\` and \`demo-shop\`.

### Before you start

You need three things.

- **A bench.** If you have none, follow [the installation of Frappe](https://docs.frappe.io/framework/user/en/installation) up to the command \`bench init\`. Then type \`cd ~\`, and after it \`bench init frappe-bench\`, so that every line of this page fits as it stands. On Windows, Frappe runs inside Ubuntu, and so does everything on this page.
- **The helper \`phd\`** on the same computer. Do **Once for each computer** in [Connect a computer](/guide?section=connect), then come back here. An older \`phd\` does not know every command of this page: update it in [Connect](/connect#agent) first.
- **A token of your GitHub account.** [Code and GitHub accounts](/guide?section=code) shows how to get one, and how to save the account here. If your apps belong to several accounts, do both for each. Will you make a new app? It has no place on GitHub yet, so the token cannot name it. Choose **All repositories** under **Repository access**, or let the token open the new one in step 3.

Then see whether everything is ready.

1. Open Terminal. On a Mac, press Command and Space, type Terminal and press Return.
2. Go into the folder of the bench. Type this line and press Return. Is your bench somewhere else? Then type only \`cd\` and a space, drag the folder into Terminal and press Return.

   \`\`\`
   cd ~/frappe-bench
   \`\`\`

3. See your apps.

   \`\`\`
   bench version
   \`\`\`

4. See whether the helper is signed in.

   \`\`\`
   phd status
   \`\`\`

**You should see** the apps of your bench with their numbers, in a new bench only \`frappe\`, and then **signed in   yes**. The words **this folder not linked** are right for now, because step 4 links it.

Type every command of this page in the folder of the bench, unless a step names another folder.

### 1. Make a site

Do you have a site already? Go on with **2. Make an app**.

1. Type this line and press Return.

   \`\`\`
   bench new-site shop.localhost
   \`\`\`

2. At **Enter mysql super user**, press Return.
3. At **MySQL root password**, type the password of the database and press Return. It was chosen when Frappe was installed. You see no letters while you type.
4. Wait half a minute. At **Set Administrator password**, choose a password for the site and keep it in your password manager.
5. Make it the site that \`bench\` uses when you name none.

   \`\`\`
   bench use shop.localhost
   \`\`\`

**You should see** \`Current Site set to shop.localhost\`.

Does Terminal say **Access denied**? Then the password of the database was wrong. At the question about **rollback**, type \`y\` and press Return. After that, begin again at 1.

### 2. Make an app and put it on the site

Do you have your apps already? Go on with **3. Give each app its place on GitHub**.

1. Type this line with the name of your app. Use small letters, and \`_\` in place of a space.

   \`\`\`
   bench new-app sales_app
   \`\`\`

2. Write a description, the name of your company and an e-mail address. At every other question, press Return.

![Terminal asks seven questions about the new app sales_app](/guide/bench-new-app.webp)

**You should see** the words \`'sales_app' created at\` and the folder of the app. More lines follow for about a minute. Then make your other apps in the same way, such as \`hr_tools\`.

Now open the site with your apps.

1. Put the apps on the site. Write the names of all your apps, with a space between them.

   \`\`\`
   bench --site shop.localhost install-app sales_app hr_tools
   \`\`\`

2. Start the site, and leave this window of Terminal open. Does the site run already? Press Control and C in its window first, or it shows an error.

   \`\`\`
   bench start
   \`\`\`

3. Open \`http://localhost:8000\` in your browser.
4. Sign in as **Administrator** with the password of the site.

**You should see** the words **Let's get your workspace ready**. Choose **Get Started** and answer the questions. For everything below, open a second window of Terminal and go into the folder of the bench again.

### 3. Give each app its place on GitHub

Do this for your own apps only. A stock app has its place already.

1. Go into the folder of the app.

   \`\`\`
   cd ~/frappe-bench/apps/sales_app
   \`\`\`

2. Say which GitHub account this app uses, with its login name in place of \`demo-work\`.

   \`\`\`
   phd git account demo-work
   \`\`\`

3. Two questions ask for your name and your e-mail address. Your saved versions show them. Return keeps what stands in brackets.
4. Terminal now says that the account was not set, because the app has no address on GitHub yet, and shows three steps. Do the first one in the browser.
5. Does Terminal also show a line with \`credential.helper\`? Type it now. Then Git remembers the token, on Linux for ten hours, and Claude can send code too.
6. Do the second of the three steps here. Type only what stands after the colon.
7. Do the third one in the same way.
8. Git asks for a password, unless it knows this account already. Paste the token of the account and press Return. You see nothing while you paste.

![Terminal asks for a name and shows three steps that put sales_app on GitHub](/guide/bench-github.webp)

**You should see** a last line that begins with \`branch\`, and the files of your app on GitHub. Do the same in the folder of \`hr_tools\`. It can use another account.

**A check mark in place of the three steps** means that the app has its place already. Type \`git push\` once, and paste the token when Git asks for it. If Git answers with a line that begins with \`git push --set-upstream\`, type that line.

**Is your token only for chosen repositories?** Then it cannot open the new one. After the first of the three steps, do what [Code and GitHub accounts](/guide?section=code) shows under **Let a token open one more repository**.

### 4. Link the bench

One command links the whole bench. It shows what it will do, and changes nothing before you say yes.

1. Go back into the folder of the bench.

   \`\`\`
   cd ~/frappe-bench
   \`\`\`

2. Type this line.

   \`\`\`
   phd link --all
   \`\`\`

3. Read the list. Each of your apps stands there, and the bench is **This folder**.
4. Type \`y\` and press Return.
5. Type the number of the app you work on most, and press Return. With only one app, this question does not come.

![Terminal lists the two apps of the bench, asks whether to go on, and which app you work on most](/guide/bench-link.webp)

**You should see** a check mark beside **This folder**. The bench is now in [Projects](/projects).

**Never type \`git init\` or \`git add\` in the folder of the bench yourself.** The folder \`sites\` holds your passwords, and \`phd link --all\` keeps it out of Git. The folders \`sites\` and \`archived\` never leave your computer.

**Linked the wrong bench?** Type \`phd unlink\` in its folder. It asks what happens with the project, and your apps and sites stay as they are. [Several services in one folder](/guide?section=services) explains the answers, under **Take out a project that was linked by mistake**.

### 5. Choose the account of each app

Only an owner can do this. The dashboard uses the account to show pull requests. A **pull request** is a proposed change that waits for approval.

1. Open the project **frappe-bench** and choose **Code → Frappe**.
2. In the row of an app, choose **Choose account**.
3. Choose the account in the list.
4. Choose **Use it**.

![The tab Frappe with the apps of the bench, and the question whether hr_tools uses the account Shop](/guide/bench-apps.webp)

**You should see** the login name beside the app. Repeat it for your other apps. If Claude wants to send code with another account than you chose, Claude Code asks you first and names both.

Is the account not in the list? Save it once in [Settings](/settings?tab=git), under **Git credentials**.

**Project app** marks the app you work on most. **Set as project app** in another row changes that.

### 6. Write a card for one app, and let Claude do it

1. Open **Board** and choose **Add card** under **To do**.
2. Write what should be different afterwards, such as "A night shift counts as one day".
3. In the menu that says **The bench itself**, choose the app.
4. Choose **Add card**.

![A new card for the app hr_tools, before it is added to the board](/guide/bench-card.webp)

**You should see** the card with the name of the app below its title. Now give it to Claude.

1. In Terminal, go into the folder of that app.

   \`\`\`
   cd ~/frappe-bench/apps/hr_tools
   \`\`\`

2. Start Claude Code.

   \`\`\`
   claude
   \`\`\`

3. Write: "Look at the open cards of this app and begin with the first one."

**You should see** that Claude knows the card, the rules and the notes of this app. In a new app it first begins its notes, in the folder \`.claude\` of the app. To change several apps together, start \`claude\` in the folder of the bench.

### 7. Check it, save it and send it

1. When Claude has finished, the card stands under **UAT**, the list of what waits for you. Open it and read how to check it.
2. Try it on your site.
3. If it is right, choose **Accept** on the card, and it moves to **Done**. If not, write what is wrong in the box under **Review** and choose **Request rework**.
4. Tell Claude: "Commit your changes and push them." To commit is to save a version. To push is to send it to GitHub.
5. In the folder of the bench, see whether everything is sent.

   \`\`\`
   phd git
   \`\`\`

![Terminal shows the word clean beside three apps, and one changed file in hr_tools](/guide/bench-git.webp)

**You should see** \`↑0\` and the word \`clean\` beside each app. \`1 changed\` means that one file is not saved yet, and \`↑1\` that one version is not sent yet.

### 8. A rule or a note for one app

1. Open **SOP**. It holds the rules that Claude follows.
2. Choose the app in the menu **App**. **The bench itself** is for a rule that every app follows.
3. Under **New step**, write the rule, such as "Ask before you change a shift of the past."
4. Choose **Add step**.

![The rules of the app hr_tools, with a new step that is ready to be added](/guide/bench-rule.webp)

**You should see** the rule below the steps of the bench. In this app Claude follows both. For a fact or a decision, use the same menu under **Knowledge → Memory**.

### 9. Later

**Another app.**

1. Do **2. Make an app and put it on the site** and **3. Give each app its place on GitHub** for it.
2. Choose its account, as in **5. Choose the account of each app**.

**You should see** the new app under **Code → Frappe** and in the menu of a card. It comes there by itself after the next answer of Claude in the bench. To have it there at once, run \`phd link --all\` in the folder of the bench.

**Update the bench.** Frappe and all apps get their newest version.

1. See whether each of your own apps is \`clean\`. If one is not, \`bench update\` stops, so commit and push it first.

   \`\`\`
   phd git
   \`\`\`

2. Does the site run? If not, type this line in a second window of Terminal, in the folder of the bench, and leave that window open. Without it, the update stops halfway.

   \`\`\`
   bench start
   \`\`\`

3. Update everything. It takes a while.

   \`\`\`
   bench update
   \`\`\`

4. Start the site again: press Control and C in its window, and type \`bench start\`.
5. Send the new state to the dashboard.

   \`\`\`
   phd index
   phd git
   \`\`\`

**You should see** the new numbers of the apps under **Code → Frappe**.

**Does your site say "This site is in read-only mode"?** Then an update stopped halfway. Do the steps again. The words go away when \`bench update\` has reached its end.

**Never use \`--reset\`**, although \`bench\` names it. It throws away what you did not send to GitHub.

**The same bench on another computer.** You make a bench there and get your apps from GitHub.

1. On the new computer, do **Before you start** and **1. Make a site**.
2. Get your app. When Git asks for a password, paste the token.

   \`\`\`
   bench get-app https://demo-work@github.com/demo-work/sales_app.git
   \`\`\`

3. Put it on the site. Repeat both steps for each app.

   \`\`\`
   bench --site shop.localhost install-app sales_app
   \`\`\`

4. Link the bench.

   \`\`\`
   phd link --all
   \`\`\`

5. Read the line **This folder**. It must name the project you have, such as \`frappe-bench #proj1\`. If it says **a new project**, type \`0\`, press Return and type the short name of your project. It stands on the project's page under **Overview**, beside **Reference**.
6. Type \`y\` and press Return.

**You should see** the same board, rules and notes. The data of your site does not come along: it is in the backup of the site.

Git does not know you on this computer yet. Do this in the folder of each app, or Claude cannot save and send there.

1. Say which account the app uses, and answer the two questions.

   \`\`\`
   phd git account demo-work
   \`\`\`

2. On Linux, type this line too. Then Git remembers the token for ten hours.

   \`\`\`
   git config credential.helper "cache --timeout=36000"
   \`\`\`

3. Send once, and paste the token when Git asks for it.

   \`\`\`
   git push
   \`\`\`

**You should see** the words **Everything up-to-date**.

**Do you use both computers?** Before you begin, get what the other one sent.

1. Go into the folder of the app.

   \`\`\`
   cd ~/frappe-bench/apps/sales_app
   \`\`\`

2. Type this line.

   \`\`\`
   git pull
   \`\`\`

**A board of its own for one app**, because another team works on it.

1. Go into the folder of the app.

   \`\`\`
   cd ~/frappe-bench/apps/sales_app
   \`\`\`

2. Make the project, with your own name for it.

   \`\`\`
   phd link --create "Sales app"
   \`\`\`

3. Let Claude commit and push the new files there. \`bench update\` stops until that is done.

**You should see** **Sales app** in [Projects](/projects). Claude uses it when you start it in this folder. Every rule and note you write there is for this one app.

**A mobile app that uses one of your apps.** [A mobile app with a Frappe app behind it](/guide?section=mobile) shows how to connect the two.`,
  },
  {
    id: "mobile",
    group: "Your computers",
    title: "A mobile app with a Frappe app behind it",
    body: `Your **mobile app** is what people have on their phone. The **Frappe app** behind it keeps the data, such as orders and customers. This page brings the two together on one computer. You do not have to be a developer. Do one step after the other.

**At the end** each of the two has its own project here and its own GitHub account. The mobile app reaches your bench from a phone, and people sign in inside it. Claude knows in the mobile app what the Frappe app offers, and hears when that changes.

| Word | What it means |
|---|---|
| **Bench** | The folder in which Frappe keeps your apps and your sites |
| **Site** | It has the data and answers when an app asks for something. On this page it is \`shop.localhost\` |
| **Frappe app** | Your own app on the bench. On this page it is \`shop_api\` |
| **Function** | One thing that the Frappe app does when the mobile app asks for it, such as "make an order" |
| **Simulator** and **emulator** | A phone in a window on your computer. For an iPhone it is called a simulator, for an Android phone an emulator |
| **Account** | The name you sign in to GitHub with |
| **Token** | A password for a program. You make one for GitHub. The mobile app gets one of its own for each person who signs in |

Write your own names in place of \`my-shop\`, \`frappe-bench\`, \`mobile-app\`, \`shop_api\`, \`shop.localhost\`, \`demo-work\` and \`demo-shop\`.

### Before you start

You need four things.

- **A bench with your own app on a site.** If you have none, do steps 1 to 3 of [A Frappe bench and all its apps](/guide?section=frappe), then come back here.
- **The folder of your mobile app**, with its own place on GitHub. [Several services in one folder](/guide?section=services) shows how to get one, under **Give a folder its own repository**.
- **The helper \`phd\`** on this computer. Do **Once for each computer** in [Connect a computer](/guide?section=connect). An older \`phd\` does not know every command of this page: update it in [Connect](/connect#agent) first.
- **A token for each GitHub account**, saved here. [Code and GitHub accounts](/guide?section=code) shows how.

**Never move a bench to another folder.** Its programs remember the folder in which they were made, and the site does not start in another one. If the two are in different places, leave them there. Step 1 shows both ways.

### 1. Link the two and connect them

**Are both in one folder?** Then one command does everything.

1. Open Terminal. On a Mac, press Command and Space, type Terminal and press Return.
2. Go into the folder that holds both.

   \`\`\`
   cd ~/my-shop
   \`\`\`

3. Type this line and press Return. It shows what it will do, and changes nothing before you say yes.

   \`\`\`
   phd link --all
   \`\`\`

4. Read the list. The bench stands there with your app, and the mobile app with its address on GitHub.
5. Type \`y\` and press Return.
6. Does Terminal ask which app you work on most? Type the number of the app behind your mobile app, and press Return. With only one app of your own, this question does not come.

![Terminal lists the bench with shop_api and the mobile app, links both and connects them](/guide/mobile-link.webp)

**You should see** a check mark beside each folder, and the words **Connected as my-shop**. Go on with step 2.

**Are they in two places?** Then link each one alone, and connect them on this website.

1. Go into the folder of the bench.

   \`\`\`
   cd ~/frappe-bench
   \`\`\`

2. Link it. When Terminal asks, type \`y\` and press Return.

   \`\`\`
   phd link --all
   \`\`\`

3. Go into the folder of the mobile app.

   \`\`\`
   cd ~/mobile-app
   \`\`\`

4. Make a project for it.

   \`\`\`
   phd link --create "Mobile app"
   \`\`\`

5. Open the project **Mobile app** in [Projects](/projects), and go down to **Connected projects**.
6. Choose **Connect a project**.
7. In the list **Project**, choose the bench.
8. In the list below it, tick your app. Click beside the list to close it.
9. Choose **Connect**.

![The form that connects the mobile app with the app shop_api of the bench](/guide/mobile-connect.webp)

**You should see** both in one table under **Connected projects**, and the name of your app beside the bench. In the project of the bench, **Code → Frappe** names the mobile app too. In every line of the next steps, leave out \`my-shop/\`.

### 2. Choose the GitHub account of each

Only an owner can do this. The dashboard uses the account to show pull requests. A **pull request** is a proposed change that waits for approval.

1. Open the project of the mobile app, and go down to **Connected projects**.
2. In the row of the bench, choose **Choose account**.
3. Open the list **Choose an account** and choose the account of the Frappe app.
4. Choose **Use it**.
5. Do the same in the row of the mobile app, with its own account.

![The bench and the mobile app in one table, each with its own GitHub account](/guide/mobile-accounts.webp)

**You should see** both login names in the table. The folder around the two, here **my-shop**, can stay without an address and without an account.

Git sends the code from this computer, so tell it too. If Terminal answers with a line that has \`credential.helper\` in it, type that line too, in the same folder. Then Git remembers the token, and Claude can send code as well.

1. Go into the folder of the Frappe app.

   \`\`\`
   cd ~/my-shop/frappe-bench/apps/shop_api
   \`\`\`

2. Say which account it uses. Return keeps the name and the e-mail address that stand in brackets.

   \`\`\`
   phd git account demo-work
   \`\`\`

3. Go into the folder of the mobile app.

   \`\`\`
   cd ~/my-shop/mobile-app
   \`\`\`

4. Say which account this one uses.

   \`\`\`
   phd git account demo-shop
   \`\`\`

**You should see** a check mark and the name of the account, both times. Does Terminal show three steps in place of the check mark? Then this folder is not on GitHub yet. Do them first.

Linking has put new files into the folder of the mobile app, such as \`.phd.json\`. They tell your other computers which project the folder belongs to. [Several services in one folder](/guide?section=services) shows how to save and send them, under **The GitHub account on this computer**.

### 3. See what the Frappe app offers

1. Open the project of the bench and choose **Code → Frappe**.
2. Go down to **Functions and DocTypes**.

![Three functions of shop_api, each with what it needs and one sentence about it](/guide/mobile-functions.webp)

**You should see** every function that the mobile app can ask for. Below them are the **DocTypes**. A DocType is one kind of record, such as an order. Claude reads the same list when it works on the mobile app, so you do not have to explain the Frappe app to it.

**Is the list empty?** Then your app has no function for other programs yet. Start Claude Code in the folder of the Frappe app and write: "Our mobile app must make an order and show the orders of the person who is signed in. Write a function for each, and say in one sentence what it does." When Claude has finished, come back to this list. The functions are in it now.

### 4. Let a phone reach the bench

A phone does not know the name \`shop.localhost\`. It asks for the number of your computer, and then the bench must know which site is meant.

1. Go into the folder of the bench.

   \`\`\`
   cd ~/my-shop/frappe-bench
   \`\`\`

2. Choose the site that answers when nobody names one.

   \`\`\`
   bench use shop.localhost
   \`\`\`

3. Start the site, and leave this window open. Does it run already? Press Control and C in its window first, because it learns of the choice only when it starts.

   \`\`\`
   bench start
   \`\`\`

4. Open a second window of Terminal and ask for the number of your computer. This line is for a Mac. If it shows nothing, type \`en1\` in place of \`en0\`. On Ubuntu, type \`hostname -I\` and take the first number.

   \`\`\`
   ipconfig getifaddr en0
   \`\`\`

5. Connect the phone to the same Wi-Fi as the computer.
6. On the phone, open the browser and type this address, with your number in place of \`192.168.1.20\`.

   \`\`\`
   http://192.168.1.20:8000/api/method/ping
   \`\`\`

**You should see** \`{"message":"pong"}\` on the phone. That is the answer of your site.

The address depends on where the mobile app runs.

| The mobile app runs in | It finds the bench at |
|---|---|
| The simulator of an iPhone | \`http://localhost:8000\` |
| The emulator of an Android phone | \`http://10.0.2.2:8000\` |
| A real phone | \`http://192.168.1.20:8000\`, with your number |

Claude writes these addresses into the app.

1. Go into the folder of the mobile app.

   \`\`\`
   cd ~/my-shop/mobile-app
   \`\`\`

2. Start Claude Code.

   \`\`\`
   claude
   \`\`\`

3. Write, with your number: "The bench answers at http://localhost:8000 in the iPhone simulator, at http://10.0.2.2:8000 in the Android emulator and at http://192.168.1.20:8000 on a real phone. Allow http only in the test version of the app, and only for these addresses. Let this version ask the phone for access to the local network."

**You should see** that the app shows something from your site, for example the opening hours. An iPhone asks once whether the app may reach devices in your network, and so does a phone with Android 17 or newer: choose **Allow**. Phones refuse an address that begins with \`http\` unless the app allows it, because others in the same Wi-Fi can read along. That is why only the test version may use it.

**Does your app also run in a browser?** Then the site must allow the address it has there. Type this line in the folder of the bench, with that address.

\`\`\`
bench --site shop.localhost set-config -p allow_cors '["http://localhost:8081"]'
\`\`\`

The site takes it within a minute, without a new start. **\`allow_cors\` is never \`"*"\` on a site with real data.**

### 5. Let people sign in inside the app

**A key or a secret in an app can be read by everybody who has the app.** So the app gets none. It opens the sign-in page of your site, and the person signs in there. Then the site gives the app a token for this one person.

First ask Claude in the folder of the mobile app: "After the sign-in, the browser must open our app again. Choose an address for that, such as com.example.shop://signed-in. Set it up in the app and tell me the address."

Then tell your site about the app.

1. Open \`http://localhost:8000/app/oauth-client\` in your browser, and sign in as **Administrator**.
2. Choose **Add OAuth Client**.
3. Under **Allowed Roles**, choose the role that the people who use the app have on your site, such as \`Customer Shop\`. Is there none? Then choose **All**, which means everybody who has an account on your site.
4. Under **Default Redirect URI**, type the address that Claude told you.
5. Under **App Name (Client Name)**, type the name of your app. People see it when they sign in.
6. Under **Redirect URIs**, type the same address again, and no second one.
7. Open **Advanced Settings**.
8. Under **Token Endpoint Auth Method**, choose **None**. It means that the app has no secret.
9. Choose **Save**.

![The form of an OAuth Client on the site, filled in for the mobile app](/guide/mobile-oauth.webp)

**You should see** a **Client ID** at the top. It is only a name, so it may stand in the app. Leave the **Client Secret** where it is: the app does not need it.

Now let Claude build the sign-in. Copy this into Claude Code in the folder of the mobile app, with your Client ID and your address: "Read what the Frappe app offers with \`phd_app_api\` before you write a call. Let the person sign in with OAuth and PKCE. Put no key and no secret into the app. The Client ID is c7gfr35968, and the address to come back to is com.example.shop://signed-in."

**You should see** the sign-in page of your site when you sign in inside the app. After it comes the page **Confirm Access**. Choose **Allow**, and the app opens again.

**Does the page say "Invalid client_id parameter value"?** Then the person does not have the role under **Allowed Roles**. If you leave that field empty, only people who may open the desk of Frappe can sign in.

**Does the sign-in work, but the app cannot make or show an order?** Then the role may not do that yet. Tell Claude in the folder of the Frappe app, with your role: "People with the role Customer Shop make orders in the mobile app, and each of them sees only their own. Give the role the rights for that."

### 6. One wish, a card on each side

"The customer chooses the day of the delivery" needs a change in both apps. Write one card for each, because each side has its own board and goes live on its own day.

1. Open the project of the bench, and open its **Board**.
2. Under **To do**, choose **Add card**.
3. Write what the Frappe app should do, such as "Orders have a delivery day".
4. In the menu that says **The bench itself**, choose your app.
5. Choose **Add card**.

![The new card for the app shop_api on the board of the bench](/guide/mobile-card-frappe.webp)

Now the other side.

1. Open the project of the mobile app, and open its **Board**.
2. Under **To do**, choose **Add card**.
3. Write what the mobile app should do, such as "Choose the delivery day".
4. Choose **Add card**.

![The new card on the board of the mobile app](/guide/mobile-card-app.webp)

Begin with the Frappe app.

1. Go into its folder.

   \`\`\`
   cd ~/my-shop/frappe-bench/apps/shop_api
   \`\`\`

2. Start Claude Code.

   \`\`\`
   claude
   \`\`\`

3. Write: "Look at the open cards of this app and begin with the first one."
4. When Claude has finished, open the project of the mobile app and choose **Activity**.

![The project of the mobile app says what is new in shop_api](/guide/mobile-news.webp)

**You should see** what is new in the Frappe app. Claude reads the same words when you start it in the folder of the mobile app. Do that now, and write the same sentence for the second card.

### 7. Which side goes live first

**The Frappe app goes first.** People get a new version of the mobile app days or weeks later, and some never get it. So old and new versions ask the same Frappe app for a long time, and it must answer both.

1. In the Frappe app, add. Do not rename or remove. A new function disturbs no old version. A new **argument**, which is a detail that a function asks for, disturbs none if it can be left out.
2. Put the Frappe app on your live site. Try it with the mobile app that people have now.
3. Then send out the new mobile app.
4. Remove the old function last, when nobody has an old version any more.

Claude follows this rule in the Frappe app, and tells you before something must go.

**Does Activity say that a function "needs a new argument" or "is gone"?** Then older versions of the mobile app stop working. Tell Claude in the folder of the Frappe app: "Older versions of the mobile app must go on working. Bring back what is gone, and let new arguments be left out."

**The version that people get uses your live site.** Its address begins with \`https\`. Do step 5 once more on that site, because it needs an OAuth Client of its own.`,
  },
  {
    id: "sync",
    group: "Your computers",
    title: "Control background sync",
    body: `**Background sync is off unless you switch it on.** New rules and pages arrive while you work in Claude Code: when a session starts, after each answer and when the session ends. Your own pages are sent after each answer. When Claude works in a second copy of the folder (a Git worktree), they are sent after that branch is merged. For most people that is enough.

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
3. Run \`phd context sync\` and wait for the word **Synced**.

![Terminal with phd status, then phd context sync that ends with Synced](/guide/sync-once.webp)

To see it in the dashboard, open the project, then **Knowledge → Docs**, and choose **Refresh status**. It shows the last check of each computer.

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
| It says **Not sent to the dashboard** | Each line names a file that stays on your computer, and why. A page needs a name that ends in \`.md\`, a picture belongs in the folder **screen shots**, and a name cannot have \`?\` or \`:\`. Rename or move the file, then run the command again |
| A file is too large | Make the picture smaller than 5.5 MB, or split a page of more than 100,000 characters |

**After the computer restarts**, background sync begins again with your next Claude Code session, if you had switched it on. To begin at once, run \`phd context start\`.

**To skip skill checks even when Claude starts**, run \`phd skills auto off\` from any folder. Use \`phd skills auto on\` to allow them again. You can always check marked skills once with \`phd skills sync\`.

### If a file is not sent

1. Under **Not sent to the dashboard**, read the line of the file. It says why the file stays on your computer.
2. In Finder, give the file another name or move it. A page needs a name that ends in \`.md\`. A picture belongs in **user documentation**, in the folder **screen shots**.
3. In the project folder, run \`phd docs sync\` again.

![Terminal after phd docs sync with three files under Not sent to the dashboard, each with the reason](/guide/docs-not-sent.webp)

**You should see** the list without that file. Files that do not belong in the dashboard can stay where they are.

### If two copies differ

If you and the dashboard both changed a page, the sync leaves that file alone and names it. The other files are done.

1. Save your own text in a file outside the project folder, for example on the desktop.
2. In the project folder, run \`phd docs pull --accept-cloud\`. The replaced files are kept outside the project.
3. Copy your changes back in and run \`phd docs sync\`.

### If you deleted a page on this computer

1. In the project folder, run \`phd docs sync\`. It names each page that is missing here and removes nothing. Read the names.
2. If all of them should go, run \`phd docs sync --delete\`. It removes them from the dashboard at once, without asking again. They go to the **Bin**.

### Pause everything from one computer

1. Open [Devices](/devices) and choose **Mark offline** beside the computer. All sync from it stops.
2. To go on, choose **Resume device** in the same place.

![Devices with Mark offline below Office Mac, and Resume device below Home Mac, which is marked offline](/guide/device-offline.webp)

Until you resume it, \`phd\` on that computer says **Device is offline. Resume it in Devices.** Neither \`phd context start\` nor signing in again undoes it. A computer that signed in with a token from [Access → Tokens](/access?tab=tokens) needs \`phd\` 0.3.6 or newer for this. With an older one Claude there can still use the dashboard: update it, or revoke that token.`,
  },
  {
    id: "commands",
    group: "Your computers",
    title: "Commands for Terminal",
    body: `You rarely need these. After \`phd setup\`, Claude Code runs most of them for you. Type a command into Terminal and press Return. For **Project folder**, type \`cd\` and a space first, drag the folder of your project into Terminal and press Return.

![Terminal in a project folder, where phd doctor checked everything and says All good](/guide/doctor-good.webp)

| Command | Where to run it | What it does |
|---|---|---|
| \`phd doctor\` | Project folder | Checks everything and prints how to fix each problem |
| \`phd status\` | Project folder | Shows who is signed in, which project this is, when it last synced and whether background sync is on |
| \`phd login --url <address>\` | Any folder | Signs this computer in |
| \`phd logout\` | Any folder | Signs this computer out and deletes the copies of your cards and notes on it |
| \`phd setup\` | Any folder | Adds the rules, tools and skill to Claude Code |
| \`phd setup --update\` | Any folder | Updates the skill and hooks, once \`phd\` itself is new. The command on [Connect](/connect) does both, so you rarely type this |
| \`phd setup --remove\` | Any folder | Removes the hooks and the connection from Claude Code |
| \`phd link\` | Project folder | Connects this folder to a project. With \`--project proj3\`, the short name below the project's title, it does not ask |
| \`phd unlink\` | Project folder | Takes that link out again, for example after a mistake. It asks what happens with the project, and your files stay |
| \`phd index\` | Project folder | Describes the code for the **Code** tab |
| \`phd git\` | Project folder | Sends the state of Git. Add \`--fetch\` to compare with GitHub first |
| \`phd sync\` | Project folder | Sends conversations that are not here yet |
| \`phd sessions\` | Any folder | Lists your conversations with Claude Code and opens one |
| \`phd sessions --cloud\` | Any folder | The same for the conversations of all your computers |
| \`phd pull\` | Project folder | Brings a conversation from another computer, without opening it |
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
2. Type the **Setup code** that came with it, then your name, your email address and a new password.
3. Choose **Create owner account**.

![The page Set up this workspace, filled in, with the button Create owner account](/guide/first-sign-in.webp)

**You should see** the empty dashboard. You are now the owner and the code no longer works.

### Invite someone

1. Open **Access → People** and choose **Invite person**.
2. Type the person's email address. A **Member** can use every project. An **Owner** can also manage people and settings.
3. Choose **Create invitation**.
4. Choose **Copy link** and send the link to the person yourself. It is shown only now, and it works once.

![The window Invite person with an email address and the button Create invitation](/guide/invite-person.webp)

The person opens the link, types a name and a password and chooses **Join workspace**. Then they see every project in this workspace. To let someone read one thing without joining, see [Read, download and share documents](/guide?section=sharing).

### Change a name

Everybody can change their own name:

1. Choose your name at the bottom left. On a phone, open the menu at the top left first.
2. Choose **Change name**.
3. Type the name and choose **Save**.

![The menu of an account at the bottom left, with Change name and Sign out](/guide/change-name.webp)

An owner can change the name of everybody. Open **Access → People** and choose **Change name** beside the person.

**You should see** the new name at once where you changed it, and after a minute on the cards, in the log and in the Bin. Nobody can be called **Claude** or **You**, because the dashboard uses these two names itself.

### Choose how people sign in

Under **Access → Sign-in** the owner can turn on email and password, Google and GitHub. You also choose how many browsers one person may use at once and after how many days they sign in again. Then choose **Save**.

- You cannot turn off the way you use yourself, so you cannot lock yourself out.
- Turning off a way stops new sign-ins. Browsers that are signed in stay until you sign them out.
- If someone reaches their limit of browsers, the one they used least recently is signed out and says why.
- If GitHub asks to link an existing account, confirm it once with Google or your password.
- Signing in with GitHub does not connect your repositories.

### Remove access

Open **Access** and choose the tab. On a phone, swipe the tabs sideways to see them all.

![Access with the tab People, and Sign-ins, Turn off and Remove below one person](/guide/access-people.webp)

| Tab in Access | What you can stop there |
|---|---|
| **People** | A person. **Sign-ins** shows their browsers, computers and tokens. **Turn off** signs them out everywhere, and they cannot sign in until you choose **Turn on**. **Remove** deletes the account. What the person did stays, with their name |
| **Browser sessions** | A browser where you are signed in |
| **Devices** | A computer that uses \`phd\` |
| **Connected apps** | A program that signed in through the browser |
| **Tokens** | A token that you made, for a script or a computer. It is shown once, when you make it |
| **Guest Portal** | A link you shared |
| **Audit** | Nothing. It lists who signed in, what was refused and what was changed |

A token is a secret like a password. Paste it only into the program that needs it, never into a chat or a card.

### If you lose a computer

1. Open [Devices](/devices) and choose **Remove** beside the computer.
2. Choose **Remove device**. That signs out \`phd\` there, but not the browser.
3. Open **Access → Browser sessions** and choose **Sign out** beside the browser of that computer. If you cannot tell which one it is, choose **Sign out everywhere else** and confirm.
4. Open the tab **Password** and choose a new password, because the browser there can have saved the old one. If you sign in with Google or GitHub, sign the computer out there instead.
5. Look through **Connected apps** and **Tokens**, and stop what you do not know.

![Devices with Remove below Office Mac, and the question with Remove device below Home Mac](/guide/device-remove.webp)

**You should see** after step 2 that the computer was removed and signed out. If a window says that it **is not signed out yet**, choose **Open Tokens** there and revoke the token that the window names. If it says that other computers are signed out too, run \`phd login\` on each of them.`,
  },
  {
    id: "deploy",
    group: "For the owner",
    title: "Put the dashboard online",
    body: `Do this once. If you can already read this page on the internet, it is done.

You need a Google account and a Google Cloud project with billing turned on. Google Cloud is the service that runs the website for you.

1. Open the page \`deploy/README.md\` in this app's GitHub repository and choose **Open in Cloud Shell**. Cloud Shell is a Terminal in your browser. It gets the code for you, so there is nothing to install.
2. Run the command below in the folder that opens, \`the-phd-engineer-project-dashboard\`. Write the ID of your Google Cloud project in place of \`YOUR-PROJECT\`, and a region near you, such as \`europe-west1\`, in place of \`YOUR-REGION\`. The ID stands beside the name in your list of projects.
3. It shows what it will make and asks **Create what is missing and deploy?** Type \`y\` and press Return. The first time takes a few minutes.

\`\`\`
./deploy/deploy.sh --project YOUR-PROJECT --region YOUR-REGION
\`\`\`

**You should see** the word **Done**, the address of your dashboard and a one-time **setup code**. Continue with [People and access](/guide?section=first-run).

To update the dashboard later, run \`git pull\` in the same folder and then the same command. Your data stays.

### Is everything working?

Open **Settings → Cloud**. It checks the database, the file storage and the secrets, and it says when the nightly clean-up last ran.

![Settings with the tab Cloud, where each part says Working or Needs attention](/guide/cloud-checks.webp)

**Working** needs nothing. **Needs attention** says below the name what to do.

Further down are the folders of the file storage. **Empty** beside one is no fault: a folder appears by itself with its first file. You do not need **Create folders** for that.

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

Almost everything goes to the **Bin** first: projects, boards, cards, notes, documents, rules and Drive files, also a file that a newer one replaced. To bring something back:

1. Open the [Bin](/bin) and find the name. The line below it says which project it belongs to, or which folder of the Drive, and who deleted it.
2. Choose **Restore** beside it.

![The Bin with a deleted card and a deleted file, each with its button Restore](/guide/bin-restore.webp)

**You should see** a message that it was restored to where it was.

After 30 days the Bin removes it for good. The owner can change the number of days under **Settings → Files**. Pasted pictures and conversations are deleted at once.

A project that is removed for good takes everything that was kept for it along: its files, its prompt, requests nobody sent yet, the access you gave to guests, and what was deleted in it before and is still in the Bin. Conversations with Claude stay under **Sessions** until you remove them there.

### Download a backup

The Bin does not help if the dashboard itself is lost. An owner can download everything as one file and keep it somewhere else.

1. Open [Settings → Backup](/settings?tab=backup).
2. Choose **Download backup**.
3. Leave the browser open until its list of downloads says that the file is finished. A large dashboard takes some minutes.
4. Check the file with the command on that page. The lines above the command say how.

![The button Download backup, and below it the command that checks the file](/guide/backup-download.webp)

**You should see** "This backup is complete", and how many projects, cards and files it holds.

Passwords and keys are not in that file. **Download credentials file**, on the same page, puts them into a second file and locks it with a passphrase you choose. Without the passphrase nobody can open it.

Anyone who has the backup can read all of it, so keep it where only you can open it.

### Load a backup on your own Mac mini

A backup can start the dashboard on your own Mac mini, or take the place of one that is there already.

1. Copy the backup and the credentials file into **Downloads** on the Mac mini.
2. Open **Setup PhD Engineer** there. How you get it is in \`deploy/macmini/README.md\`.
3. On the first page, choose **With a backup that I downloaded**.
4. Type the names of the two files and the passphrase.
5. Go through the other pages. On the last one, choose **Install**.

![The first page of the setup on a Mac, with the names of the backup and the credentials file](/guide/mac-setup-backup.webp)

**You should see** "The backup is loaded" and a list that shows the same numbers for the file and for the Mac.

The whole file is checked before anything changes. If the Mac has a dashboard already, you type the word **replace** first. The backup then takes the place of all its data. Nothing is merged, and the old data is kept on the Mac.

Then make the new dashboard yours:

1. Open the address that the setup shows and sign in with your old password. Without the credentials file, the last lines say how you get in. Do the next steps there, not in the old dashboard.
2. Open **Access → People** and **Guest Portal**. Everybody who had access on the day of the backup has it again. If you removed somebody since, remove them once more.
3. Open the **Bin**. If you want something back from it, choose **Restore** beside it today. In the coming night the dashboard deletes for good what has been in the Bin longer than the days under **Settings → Files**.
4. On each computer that uses \`phd\`, run \`phd login --url\` with the new address. Then run \`phd link\` in the folder of each project.
5. Open **Settings → Cloud** in the new dashboard. It shows whether everything works.

### Go back to a nightly copy on your Mac mini

A Mac mini makes a copy of the whole dashboard each night at 3:17 and keeps the last 14. When something was changed or deleted by mistake, you can go back to one of them.

1. Open **Terminal** on the Mac mini.
2. Paste this line and press Return. It asks for the password of the Mac, which stays invisible while you type. Then it lists the copies.

   \`\`\`
   sudo /opt/phd/bin/phdctl restore
   \`\`\`

3. Type the same line again with the name of a copy behind it, and press Return.
4. Read what it says. Then type \`replace\` and press Return. With any other word nothing changes.

![Terminal on the Mac mini: the list of the nightly copies, and one of them loaded](/guide/mac-restore.webp)

**You should see** "loaded: the database and the files". The dashboard is off for about a minute.

What you saved after that copy is not in it. It is not lost either: it is put aside, and the last lines show the command that goes back to it, and the one that deletes it when you are sure. If you want something back from the [Bin](/bin), take it out on the same day.

### Automatic backups by Google Cloud

Google can also copy the database every day and keep earlier versions of the files. These copies stay in your Google Cloud project. The commands are in \`deploy/README.md\`. Google charges a little for this.`,
  },
  {
    id: "help",
    group: "Help",
    title: "When something goes wrong",
    body: `1. Open Terminal in the folder of your project and run \`phd doctor\`. It checks each part. A line with ✗ is a problem, and the line below it, after **fix**, is the command that repairs it.
2. Run that command, then \`phd doctor\` again, until it says **All good**.

![Terminal where phd doctor found two problems and names phd setup as the fix](/guide/doctor-fix.webp)

Something else? Look for the words you see.

| What you see | What to do |
|---|---|
| Terminal says \`phd\` is not found | Do step 2 under **Once for each computer** in [Connect a computer](/guide?section=connect). Then open a new Terminal window |
| **Git is required to link this project** | Terminal is in the wrong folder, or the project is not kept with Git yet. See **Once for each project folder** in [Connect a computer](/guide?section=connect) |
| The download command fails with 401 | It is older than 15 minutes. Reload [Connect](/connect) and copy it again |
| **The dashboard did not accept this machine's token**, or **unauthorized** | The sign-in of this computer has ended. Run \`phd login\` with the address shown on [Connect](/connect) |
| **Device is offline** in Claude or Terminal | Someone chose **Mark offline** for this computer. Open [Devices](/devices) and choose **Resume device**. Signing in again does not help |
| **This request cannot be approved** when you connect an app | The app asked for something that the dashboard does not have, and nothing was shared. Update the app, and start the connection again from there |
| Claude does not know the project | Run \`phd status\` in its folder. If it is not linked, run \`phd link\` and choose the existing project |
| You linked the wrong folder | Run \`phd unlink\` in it. It asks what happens with the project, and your files stay. [Several services in one folder](/guide?section=services) explains the answers, under **Take out a project that was linked by mistake** |
| Claude does not know the PhD Engineer skill | Run \`phd setup\` once on that computer |
| [Devices](/devices) still shows an old version | Run the first command from [Connect](/connect) on that computer, then restart Claude Code |
| **unknown option** or **unknown command** in Terminal | \`phd\` on this computer is older than the instructions. Update it with the first command from [Connect](/connect), then try again |
| Conversations are missing here | Run \`phd sync\` in the project folder. Before that, \`phd status\` says how many are **not sent yet** |
| **this conversation is not saved in the dashboard** in Claude Code | You started Claude Code in a folder that has no project. To give it one, see [Read and continue conversations](/guide?section=sessions), under **If a conversation is not saved** |
| **diverged** in Terminal | One conversation went on in two places. \`phd sync\` prints how to keep this computer's lines, and how to keep the dashboard's |
| **The dashboard did not answer** when Claude Code starts | You are offline, or the server was asleep. Claude works with the copy on this computer. See [Your rules](/guide?section=sop), under **If the dashboard does not answer** |
| **The dashboard stopped answering after … files** | The files it counts are done. Check your connection and run the same command again. It goes on from there |
| **Background sync is off from now on** | An update ended a check that nobody had asked for. Rules and pages still arrive while you work. To have it back, see [Control background sync](/guide?section=sync) |
| The **Code** tab is old or empty | Run \`phd index\` and \`phd git\` in the project folder |
| The project is called a Frappe one and is none | \`phd\` older than 0.3.7 took its folder \`apps\` for a part of Frappe. Update it with the first command from [Connect](/connect) and run \`phd git\` in the project folder. Then open **Overview → Edit** and untick **Frappe** under **Built on** |
| A document shows a conflict | See [Control background sync](/guide?section=sync), under **If two copies differ** |
| **Not saved yet** beside a text | Your words are kept in this browser for 30 days, but the dashboard does not have them. Check the connection and save again |
| Something **is too long** | Nothing was cut and nothing is lost. The message names the text and says how many characters fit. Shorten it, or put a part of it somewhere else, and save again |
| What you pasted is **too long** for this field, or this field is **full** | The field took the beginning only. After a paste, the message counts what is missing. Shorten the text |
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

A person reads the log in the **Activity** tab of the project, the newest entry first. What they ask Claude in a linked folder stands there by itself, in their own words. A good entry of yours says what was done and why, or how to check it.

![The Activity tab of a project, with a request and what Claude wrote about its work](/guide/claude-log.webp)

### The tools

A token with **read** scope sees only the read tools. Nothing that manages access (tokens, people, settings) is a tool.

- **Start here:** \`phd_briefing\`, \`phd_project_context\`, \`phd_guide\`, \`phd_health\`, \`phd_resolve_ref\`.
- **Find anything:** \`phd_search\`. Use it before you ask a person where something is.
- **Projects:** \`phd_list_projects\`, \`phd_get_project\`, \`phd_create_project\`, \`phd_update_project\`, \`phd_connections\`, \`phd_connect_app\`, \`phd_app_api\`. The last one says what a Frappe app offers to other programs.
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
