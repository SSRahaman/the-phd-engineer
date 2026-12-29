# The PhD Engineer: the plain-language guide

This guide explains the whole system in everyday words: what it is, how to put it online,
how to connect your computers, and how to use it every day. You do not need to be a
programmer. Where you must type something, it is shown in a grey box. Copy it exactly and
change only the words in CAPITALS.

> **One rule above all:** never paste a password, key or token into a chat with Claude or
> anyone else. Every step below keeps them out of chats.

---

## 1. What it is, in one minute

Claude Code is very good at writing software, but each session forgets the last one. The
PhD Engineer is a **shared notebook** that every Claude session and every one of your devices
reads from and writes to. It remembers:

| It keeps | What that means for you |
|---|---|
| **The SOP** (your rules) | Claude reads your house rules before it touches any code, every time. |
| **Cards** (the to-do board) | Every piece of work is a card. Claude tags each one as a *bug* or a *task*. |
| **The log** | What changed, when, and why, in one or two sentences per change. |
| **Memory** | Lasting facts about a project, so nobody has to explain them twice. |
| **Sessions** | Your Claude Code conversations, synced to your phone, tablet and other computers. |
| **Files** | Everything you attached, per project. You can see and delete each one. |
| **Docs** | The project's documentation. The same pages are in the dashboard and in your project's folder (see section 7). |

It has two parts:

1. **The dashboard**, a website you own. It runs on your Google Cloud account.
2. **`phd`**, a small helper you install on each computer. It connects that computer's
   Claude Code to the dashboard.

---

## 2. Put the dashboard online (about ten minutes)

You need a Google account and a Google Cloud project with billing turned on.

1. Open [`the-phd-engineer-project-dashboard/deploy/README.md`](the-phd-engineer-project-dashboard/deploy/README.md)
   and press **Open in Cloud Shell**. A terminal opens in your browser with everything
   already in it. Nothing to install.
2. Run this one line (put in the ID of your project, not its name, and a region such as `europe-west1`):

   ```sh
   ./deploy/deploy.sh --project YOUR-PROJECT --region YOUR-REGION
   ```

3. It shows what it will make and asks **Create what is missing and deploy?** Type `y` and press Return.
4. Wait for the word **Done**. It prints two things. Keep both:
   - the **address** of your dashboard;
   - a one-time **setup code**.

The script creates everything for you: the database (Firestore) with its indexes, the file
storage (a Cloud Storage bucket) with its folders, the passwords the app keeps for itself
(in Secret Manager) and a nightly clean-up. Running the same line again later **updates**
the app. It never deletes your data.

---

## 3. Make it yours

1. Open the address in your browser.
2. Type the setup code, your name, your email and a new password.
3. Choose **Create owner account**.

![The page Set up this workspace, filled in, with the button Create owner account](phd%20documentation/user%20documentation/screen%20shots/first-sign-in.webp)

You should see the empty dashboard. You are now the **owner**. The code stops working, so nobody else can use it.

To let someone in:

1. Open **Access → People** and choose **Invite person**.
2. Type the person's email address.
3. Choose **Create invitation**.
4. Choose **Copy link** and send the link to the person yourself. It works once.

**Optional: sign in with Google or GitHub.** Email and password works without this. If you
want the Google or GitHub button, follow "Sign in with Google or GitHub" in the
[deploy guide](the-phd-engineer-project-dashboard/deploy/README.md). The secret part is typed
into Google's own secret store from your keyboard. It never goes into a file or a chat.

**Optional: let Firebase keep the passwords.** Add `--identity firebase` to the deploy line, and
Firebase Authentication (Google's sign-in service) keeps everyone's password and runs "Continue
with Google". The sign-in page then has **Forgot your password?**: Firebase emails a link to
choose a new one. Invitations, roles and Access → Sign-in work exactly as before. Firebase is
switched on once, by you, in its own console (about five minutes). The full setup, with the files
in a Utho bucket too, is
[Google Cloud + Utho](the-phd-engineer-project-dashboard/deploy/GOOGLE-UTHO.md).

**Choose how people sign in.** Open **Access → Sign-in** (owners only). There you can:

- switch each way in on or off: email and password, Google, GitHub. A provider that is not set up
  yet says how to set it up and shows the address to give Google or GitHub;
- say whether one person may be signed in on several browsers at once — a phone, a laptop, a
  second computer — and, if you like, at most how many. Over the limit, a new sign-in signs that
  person out of the browser they used least recently, and tells them;
- say how many days a sign-in lasts before the person signs in again (1 to 90; 30 to start).

You cannot switch off the last way in that you use yourself, so you cannot lock yourself out.
Switching a way off stops new sign-ins with it; browsers already signed in stay until you sign
them out. **Access → People → Sign-ins** shows one person's browsers, computers and tokens and signs
them out of one or all. Everyone sees their own under **Access → Browser sessions**. Computers signed in
with `phd login` and API tokens have their own screens and are not touched by these limits.

**Optional: your own web address.** See "Your own domain" in the same guide.

---

## 4. Connect each computer you use

**Only using the dashboard?** Sign in through your browser. Skip all Terminal steps.

**Using Claude Code on a new laptop?** Install the agent once. You can download it directly from **Connect** without cloning the PhD Engineer repository.

**Already connected?** Run `phd status` in your project folder. If the right project appears and `phd doctor` says **All good**, skip setup.

### Once per Mac or Linux computer

Make sure Node.js 18 or newer, Git and Claude Code are installed ([how to check](phd%20documentation/user%20documentation/05-connect-mac.md#before-you-start)). Open **Connect** on your dashboard. Each command there is in a grey box, and the button at its right end copies it. Paste it into Terminal and press Return. Any folder will do.

1. Run the command under **Download and install on macOS or Linux**. It ends with a line such as **phd 0.3.9 is installed**. The two commands in that line are steps 3 and 4. The private command expires in 15 minutes. Reload Connect if you need a fresh one.
2. Run the command under **Keep phd available in every new Terminal window**. It says nothing, and that is right. On Linux, write `~/.bashrc` in place of `~/.zshrc`.
3. Run the command under **Sign in to this dashboard**. The page **Approve a device** opens in your browser. Check that it shows the same code as Terminal, then choose **Approve**.
4. Run the command under **Set up Claude Code**. It enables Claude Code tools, session uploads and Git updates. You can close the browser afterwards.

![The page Connect with its four commands and the copy button of each](phd%20documentation/user%20documentation/screen%20shots/connect-commands.webp)

**Skip the local install commands if you used the download.** If you already have the PhD Engineer repository and prefer to install from it, expand **Install from an existing local copy** on Connect. Choose one command matching your folder in place of step 1. Keep that copy on disk.

### Updates on each computer

**Dashboard.** An open dashboard checks for a new release when you come back to its tab. An untouched page may reload by itself. If you see **Dashboard update available**, save your work and choose **Reload dashboard**.

**Agent.** You update it yourself.

1. In **Devices**, look for **Update to** beside a computer.
2. On that computer, open **Connect**, copy the first command again and run it in Terminal. Any folder will do.
3. Restart Claude Code.

![Devices, where Office Mac has a link that begins with Update to](phd%20documentation/user%20documentation/screen%20shots/devices-update.webp)

Look for a line such as `✓ skill: 0.3.8 → 0.3.9`: the command updates `phd` and the PhD Engineer skill that Claude Code uses. Your sign-in and project links stay in place, and background sync if you switched it on yourself. If Terminal says **Background sync is off from now on**, an older version had switched it on without asking. [More on updates](phd%20documentation/user%20documentation/05-connect-mac.md#update-an-existing-agent).

**Project SOP.** Each linked checkout gets its project’s rules when you start Claude Code online with the PhD Engineer hooks installed. To get the latest rules and documentation once, run `phd context pull` inside that linked Git folder. You can close your browser.

### Once per project folder

The project's files have to be on this computer. If they are missing, first clone or transfer the project.

1. Open Terminal in the folder of your Git project. On a Mac, type `cd` and a space, drag the folder from Finder into Terminal and press Return.
2. Run `git status`. If it says **not a git repository**, this may be the wrong folder. Only for a brand-new project, run `git init` here.
3. Run `phd link`. Type the number that stands in front of the **existing project** to keep its board and documentation, and press Return. Type `n` only for a new project. If you know its short name, a command such as `phd link --project proj1` does the same.
4. Run `phd doctor` and look for **All good**. Open a new Claude Code session there.

![Terminal with git status and phd link, where 3 was typed for the project My website](phd%20documentation/user%20documentation/screen%20shots/link-folder.webp)

**Linked a folder by mistake?** In that folder, run `phd unlink`. It asks what happens with the project, and your files stay as they are. [Take out a project that was linked by mistake](phd%20documentation/user%20documentation/13-several-services.md#take-out-a-project-that-was-linked-by-mistake) explains the answers.

**The laptop asks the dashboard only while you work in Claude Code.** See [Control background sync](#control-background-sync) for how to refresh one project at once, or to have the laptop look for changes every minute.

---

## 5. Using Claude in the cloud or on your phone

- **On your phone or tablet:** open the dashboard address. The board, sessions, files and
  docs all work on small screens. While Claude works on a computer, its session is sent as it goes. An open
  page shows the newest part when you come back to it or press Refresh.
- **Claude on the web, or any computer without `phd`:** connect the dashboard's own MCP
  server (the way Claude talks to tools):

  ```sh
  claude mcp add --transport http phd https://YOUR-ADDRESS/api/mcp
  ```

  The dashboard's **Connect** page shows this line with your address already filled in.
  Claude then calls `phd_project_context` first, which hands it the SOP, the open cards and
  the recent log.
- **Programs and scripts:** open **Access → Tokens** and choose **New token**. Give it a name
  and the smallest permission that works: **Read**, **Read and write** or **Admin**. Copy the
  token before you close the window, because it is shown only once. Store it in your password
  manager or your server's secret settings, never in a chat or in the code.

---

## 6. Everyday use

| You want to… | Do this |
|---|---|
| Start work on a project | Open Claude Code in the linked folder. The SOP is already in front of Claude. |
| Find anything | Press **Ctrl K** (**Cmd K** on a Mac) on any page, or **Search** in the sidebar. Type a few words; open the result with Enter. Claude has the same search. |
| Give Claude a job | Add a card on the board, or ask Claude to add one. Claude tags it *bug* or *task*. |
| Check what Claude did | Open the card. Its history and the project log say what changed and why. |
| Correct Claude | Leave feedback on the card. Claude reads card feedback before anything else. |
| Finish a card | Move it to **Done** yourself, after checking. Claude never marks its own work done. |
| Change the rules | Edit the project's **SOP**. Every session picks up the change. |
| Give a Frappe app its own memory | **Code → Frappe → Set as project app**. In the next session in the bench folder, Claude writes what it learns about the app in `apps/<app>/.claude` and what all apps share in the bench's `.claude`. |
| Let a mobile app use a Frappe app | Open **Guide → A mobile app with a Frappe app behind it** and follow the steps. Claude then reads what the Frappe app offers, and hears when it changes. |
| Get the latest on another computer | Run `phd pull`. |
| Remove a file | Open the project's **Files** and delete it. An asset goes to the **Bin** first, and so does a file in **Drive**. A file that you replace with a newer one of the same name goes there too. A pasted file is deleted for good. |
| Undo a delete | Open the **Bin** and restore it. |
| Tidy unused files | They are cleaned up automatically after 30 days. The owner can change this in **Settings → Files**. |

### Read the board

An open board does not change by itself when Claude moves a card. Switch to another tab or app and come back, or choose **Refresh** beside the search box.

**All**, **Tasks** and **Bugs** count open work in To do, Working on it and Testing. UAT and Done remain visible for review and history. A card counts again when you request rework.

### Control background sync

**Background sync is off unless you switch it on.** New rules and pages arrive while you work in Claude Code: when a session starts, after each answer and when the session ends. Your own pages are sent after each answer. When Claude works in a second copy of the folder (a Git worktree), they are sent after that branch is merged. For most people that is enough.

Switched on, the computer also looks for changes in its linked projects every minute, and for marked skills every five minutes, even when Claude is not running. Use it if you want to read new pages in the folder without opening Claude Code.

**Start or stop from any folder in Terminal. For a one-time sync, open the linked project folder.** Once you sign in with `phd login`, you can close the browser.

| What you want | Where to run it | Command |
| --- | --- | --- |
| See whether it is on | Any folder | `phd status` |
| Switch background sync on | Any folder | `phd context start` |
| Switch it off again | Any folder | `phd context stop` |
| Refresh one project and sync its documentation once | That project’s linked Git folder | `phd context sync` |

Each computer has its own setting. **Devices** shows **Background sync on** or **Background sync off** beside a computer with `phd` 0.3.6 or later.

**To sync once**

1. Open Terminal in your linked project. On a Mac, you can type `cd` followed by a space, drag the project folder from Finder into Terminal and press Return.
2. Run `phd status`. Check the project name and folder before continuing. If you see the wrong project, change folders.
3. Run `phd context sync` and wait for the word **Synced**.

![Terminal with phd status, then phd context sync that ends with Synced](phd%20documentation/user%20documentation/screen%20shots/sync-once.webp)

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

### App global skills

A *skill* is a folder of instructions and reference files that Claude uses for one kind of work.
The dashboard keeps your skills in one place, the **App global skills**, so every project, every
computer and every Claude has the same ones. A skill can be large: its files are stored in the
dashboard's object store (your Google Cloud bucket, S3, or a folder on your Mac mini).

| You want to… | Do this |
|---|---|
| Add a skill | Open **Skills** (the page is called App global skills), press **Add skill** and drop the skill's folder (or a `.zip`). From a computer: `phd skills push <folder>`. |
| Start a new skill | Press **Download template**. You get `SKILL.md`, `index.md` (a table of every topic and the file it is in), `topics/` (one topic a file) and `learn/` (a step-by-step guide for someone new to the subject, each part saying what to read first). Fill in everything written `<like this>`, then add the folder. |
| Let Claude use it | Nothing. Claude sees the list of published skills, reads a skill's `index.md` first and opens only the files a task needs. |
| Name a skill in a project's prompt | In the project's **Prompt** tab, type `//` and pick the skill. It is written as `skill:<name>`, and Claude loads it before it starts. |
| Have Claude write a missing skill | Ask Claude, or start the `write_skill` prompt. Claude looks the subject up at its official sources and proposes the skill; it waits for you. |
| Put it into Claude Code on one computer | `phd skills install <name>` |
| Put it on every computer | On the page **Skills**, tick the box beside the skill and choose **Enable auto-sync**. A linked computer gets it when the next Claude Code session starts there. To do it now: `phd skills sync`. |
| Approve changes | A version sent by Claude or by a computer waits for you, with a note of what changed and where it came from. Open **Skills** and press **Update all**. A version that needs a closer look is shown to you first. |
| Get the newest version on a computer | A skill with **Auto-sync** gets it by itself when the next Claude Code session starts. For every other skill, run `phd skills update`. |
| Go back to an older version | Open the skill and scroll down to **Versions**. Choose **Go back to this** beside the version that was good. |
| Make one skill the same on a computer and here | `phd skills sync <name>`. It gets the newer version, or sends yours for you to publish. If both changed, it stops and lists the files. Update `phd` first on this computer: open **Connect**. |
| Remove a skill | Delete it on its page. For 30 days it can be restored from **Skills → Deleted**. |

---

## 7. Where documentation lives

Open **Projects → your project → Knowledge → Docs** to read the developer and user pages. In your linked Git project, the same pages live here.

```text
phd documentation/
  dev documentation/
  user documentation/
    screen shots/
```

Put pages in folders when there are many: one folder for each app or topic, and folders inside those if you need them. The dashboard and the Guest Portal show the same folders, which open and close. `README.md` comes first in its folder and the other pages follow their file names, so `01-start.md` comes before `02-orders.md`.

To publish local edits and download available changes once, run `phd context sync` from that project folder. Check **Knowledge → Docs** for your computer’s last report. If you see a conflict, save your own text in a file outside the project folder and compare both versions before choosing which to keep.

See [Control background sync](#control-background-sync) to choose when your computer checks for updates. Use Git separately to move source code between computers.

Keep a `README.md` in each folder and short notes for important components so developers can understand them in place.

Claude also re-reads your SOP after it looks anything up on the web, so a web page can never
push your rules out of its mind.

---

## 8. Keeping your data safe

Inside the app, almost everything deleted goes to the **Bin** first and can be restored. Pasted files and conversations are deleted for good.

**A copy that is yours.** Open **Settings → Backup** and choose **Download backup**. You get one file with
everything: projects, cards, notes, documentation, sessions and uploaded files. **Download credentials
file** on the same page puts the passwords and keys into a second file, locked with a passphrase you
choose. The steps, and how to check a file, are in
[Download a backup of everything](phd%20documentation/user%20documentation/12-backup.md).

**Copies that make themselves.** To protect against losing the database or the storage, you can also turn
on Google Cloud's own backups. They cost a little extra, so the deploy does not switch them on for you.
Run the ones you want in Cloud Shell (put in the ID of your project, not its name).

A daily copy of the database, kept for a week:

```sh
gcloud firestore backups schedules create --project YOUR-PROJECT --database='(default)' \
  --recurrence=daily --retention=7d
```

Every change of the last 7 days as well, so that the database can go back to any minute of them. This only
switches that on. It restores nothing:

```sh
gcloud firestore databases update --project YOUR-PROJECT --database='(default)' --enable-pitr
```

Earlier versions of uploaded files:

```sh
gcloud storage buckets update gs://YOUR-PROJECT-phd-files --versioning
```

---

## 9. Updating and checking

- **Update the app:** run the same deploy line from section 2 again.
- **Check that everything works:** sign in as the owner and open **Settings → Cloud**, or run
  `./deploy/deploy.sh status --project YOUR-PROJECT --region YOUR-REGION`. It tests the
  database, the storage and the schedule, and says what is wrong.
- **Update `phd` on a computer:** use the command on the dashboard's **Connect** page (section 4,
  "Updates on each computer"). If you installed from your own copy of this repository, pull the
  latest copy, then run `npm install -g ./the-phd-engineer && phd setup --update`. The second half on its
  own does not update `phd`. If Terminal answers **unknown option**, `phd` is still the older one.

**Settings → Cloud** looks like this. **Working** needs nothing. **Needs attention** says below the name what to do.

![Settings with the tab Cloud, where each part says Working or Needs attention](phd%20documentation/user%20documentation/screen%20shots/cloud-checks.webp)

### Cleaning up after trying it on a Mac

Trying the app on your own Mac leaves about 1 GB behind: the downloaded packages, the build,
the test folders, and any test data. One command removes what this project added, and only that. Run it
from the folder of this repository:

| Command | What it does |
|---|---|
| `bash clean-mac.sh --dry-run` | Shows what it would remove, and where it would put the backup. It changes nothing |
| `bash clean-mac.sh` | Makes the backup, then removes it all. It asks first |
| `bash clean-mac.sh --keep-data` | Frees the space, and keeps your test data and your sign-in |

It shows every item with its size before it deletes anything, and asks you to type `delete` before
removing data that cannot be made again.

**Your data is backed up first.** Before anything is deleted, the script copies your databases
into a folder in your home folder, `PhDEngineer-backups`, one folder per run (named with the date
and time). Only you can open it. The script never deletes it.

- **The app's local data** (`<date>-dashboard-data`): the database, copied the safe way (with
  SQLite's own copy, which also catches the latest changes) and checked; your uploaded files in
  `files.tar.gz`; and a `SHA256SUMS` file that proves nothing changed on the way. If any check
  fails, the script stops and deletes nothing.
- **The Mac mini setup**, if it is installed on this Mac (`<date>-macmini`): it makes its own last
  backup before it removes itself, and stops, deleting nothing, if it cannot.
- **Not copied:** your sign-in for `phd` (a secret; it is signed out instead), and the `.env`
  files and `phd.config.json` (settings that may hold passwords). Copy those yourself first if
  you want to keep them.

To put the backup somewhere else, add `--backup-dir /full/path/to/a/folder`. A folder inside this
repository, inside a temporary folder, or inside anything the script cleans is refused. To delete
without a backup, you must say so with `--no-backup`.

It **never** removes, changes or downgrades:

- programs you already had, or installed to try this: Node.js (however you installed it), npm,
  Homebrew and everything it installed, git, Tailscale, Xcode's command line tools. If Node was
  updated for the Mac mini setup, it stays updated. The only program it removes is the `phd`
  command this project installed. (The Mac mini setup removes its own private copy of Node in
  `/opt/phd`, which nothing else uses.)
- your backups.
- the app's own files (anything git keeps). Delete the folder yourself when you no longer need it.
- your Claude Code skills (`~/.claude/skills`).
- anything in your clouds (Cloud Run, Firestore, buckets). It only looks at this Mac.

To bring the data back later, stop the app first. Then run this from the folder of this repository, with
the name of your backup folder in place of `DATE-dashboard-data`. It is one command: copy all of it.

```sh
B=~/PhDEngineer-backups/DATE-dashboard-data D=the-phd-engineer-project-dashboard/data &&
(cd "$B" && shasum -a 256 -c SHA256SUMS) && mkdir -m 700 "$D" &&
cp "$B/phd-store.sqlite" "$D/" && tar -xzf "$B/files.tar.gz" -C "$D"
```

It checks the backup first, and each line of that check ends with **OK**. Does it end with **File exists**?
Then there is data in the app already, and nothing was changed. To use the backup in its place, give the
folder `the-phd-engineer-project-dashboard/data` another name and run it again.

---

## 10. Problems and fixes

| What you see | What to do |
|---|---|
| "The dashboard did not accept this machine's token", or Claude says "unauthorized" | Run `phd login` on that computer. |
| "Device is offline. Resume it in Devices." | Someone chose **Mark offline** for that computer. Open **Devices** and choose **Resume device**. Signing in again does not help. |
| Claude does not know the project | Run `phd link` in the project folder. |
| "The dashboard did not answer" when Claude Code starts | You are offline, or the server was asleep. Claude works with the copy on this computer. When you are online, ask it to read the project again. |
| A conversation is "not sent yet" in `phd status` | It ended without a connection. Start Claude Code in a linked folder, or run `phd sync`. |
| Claude does not know the PhD Engineer skill on a new computer | Do the steps under "Once per Mac or Linux computer" in section 4. `phd setup` installs the skill. |
| Anything else on a computer | Run `phd doctor` and follow what it prints. |
| The dashboard looks wrong | Open **Settings → Cloud**, which tests each part. |
| Lost the setup code before using it | See "Checking a deployment" in the deploy guide. |

---

## 11. What is not finished yet

Some features are designed and checked but **not built yet**. They are listed honestly in
[`ROADMAP.md`](the-phd-engineer-project-dashboard/ROADMAP.md), and their full designs are in
[`docs/designs/`](the-phd-engineer-project-dashboard/docs/designs/):

- the code map (lets Claude find the right files without reading the whole codebase);
- guides for most languages and frameworks (Frappe, Rust, Flutter, Swift and others). Six are written: HTML,
  CSS, Tailwind CSS, JavaScript, Next.js and Node.js back ends;
- one-command setup on AWS, Utho and your own servers, with CI/CD, git sign-in and a daily
  Google Drive backup;
- a full automatic sync of the Drive docs folder layout.

Until those land, use the Google Cloud setup in this guide. It is complete and tested.

To run it on a Mac mini at home instead, with no cloud bill, and open it from your phone over
Tailscale: [`deploy/macmini/README.md`](the-phd-engineer-project-dashboard/deploy/macmini/README.md). A
[downloaded backup](the-phd-engineer-project-dashboard/deploy/macmini/README.md#load-a-downloaded-backup) brings
your projects, files and people along. The setup is built and was tested on a MacBook, with stand-ins for the
parts that change the system. Nobody has set up a real Mac mini with it yet.
