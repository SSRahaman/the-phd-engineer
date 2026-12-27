[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Several services in one folder

A product often has several **services**: a backend, a website, a mobile app, a desktop app. They lie side by side in one folder, the **master folder**. This page is for you if you have such a folder. You do not have to be a developer to follow it.

```text
My product/          the master folder
├── backend/
├── website/
├── mobile app/
└── desktop app/
```

**At the end** each service has its own board, its own rules and its own GitHub account, and Claude knows that they belong together.

**Before you begin** you need two things.

- The helper `phd` on this computer. [Connect a Mac or Linux computer](05-connect-mac.md) shows how to get it.
- A **token** for each GitHub account. That is a password for programs, and [GitHub accounts](03-github.md) shows how to make one.

**To open Terminal on a Mac**, press Command and Space, type Terminal and press Return. The name before the `%` sign, on Linux before `$`, is the folder you are in. A new window starts in your home folder, and a `~` stands for it.

The dashboard has the same steps in short, under **Guide → Several services in one folder**. Do you use Frappe? Read [Several apps in one Frappe bench](#several-apps-in-one-frappe-bench) first.

## One repository or several?

| Word | What it means |
| --- | --- |
| **Repository** | A folder that the program Git looks after as a whole. Git keeps every saved version of its files |
| **Commit** | One saved version |
| **GitHub** | A website that keeps a copy of a repository |
| **Push** | Sending your commits to GitHub |
| **Account** | The name you sign in to GitHub with |

Two facts explain the steps on this page.

- **GitHub gives access to a whole repository, never to one folder in it.** So a service can have its own account only if it has its own repository.
- **In PhD Engineer, one repository is one project, and one project uses one GitHub account.**

| | One repository for everything | One repository for each service |
| --- | --- | --- |
| Choose it when | The same people work on all services, with one account | A service has its own account, its own people or its own release dates |
| What you get here | One project with one board and one set of rules | A project for each service, and one for the master folder |
| What to do | Link the folder with the command below. You are done | Follow this page to the end |

In one repository, a rule can still be for one service only. Open **SOP** in the project and give that step the folder of the service.

You do not need to know which one you have. The next command shows it, and asks before it changes anything.

## Link everything with one command

1. Open Terminal in the master folder. On a Mac, type `cd` and a space, drag the folder from Finder into Terminal and press Return.
2. Type this line and press Return. It shows what is in the folder.

   ```sh
   phd link --all
   ```

3. Read the list. To give a project another name or to leave a folder out, type its number, press Return and answer the question.
4. Type `y` and press Return.

![Terminal lists the services of My product and asks whether to go on](screen%20shots/link-all-plan.webp)

**You should see** a check mark beside each service, and the address of a page with all of them.

To look first and change nothing, run `phd link --all --check`.

### What the list says

| Beside a folder | What it means |
| --- | --- |
| **a new project "…"** | The dashboard gets a project with this name |
| **goes to …, by its Git address** | The project is there already, for example from another computer |
| **is linked to …** | Nothing to do |
| **no address on GitHub yet** | The folder has a repository, and GitHub has no copy of it. [The GitHub account on this computer](#the-github-account-on-this-computer) shows the way |
| **left out: it has no Git repository of its own** | Git keeps no version of these files yet. [Give the folder its own repository](#give-a-folder-its-own-repository) |
| **a part of this folder** | The services share the repository of the master folder |

After a number, type the new name, or `-` to leave that folder out. Nothing in a folder changes when it is left out.

When all services share one repository, the list looks like this. The product then gets one project. That is right if one account is enough.

![Terminal says that My product is one Git repository for everything](screen%20shots/link-all-one.webp)

### What the command writes

- **In each folder that it links:** `.phd.json` names the project. `.phd/SOP.md` and `CLAUDE.md` hold the rules, so Claude reads them at the start of every conversation.
- **In the master folder:** a project too, for work that concerns several services. If the folder had no repository, it gets one. The file `.gitignore` leaves out the services, passwords and keys, and `.ignore` lets Claude search in the services all the same.
- **In the dashboard:** the projects are connected, so each one knows the others.

You can run the command again at any time. It does only what is missing.

## Give a folder its own repository

You need this in two cases. A service stands under **Left out**. Or the list says **one Git repository for everything**, and a service needs another account than the rest. Do it for one service at a time. Your files stay where they are.

1. Open Terminal in the folder of the service. Its name must stand before the `%` sign. If a `~` stands there, stop: the next step would take your whole home folder.
2. Run these lines. The first one makes the repository. The second one keeps passwords and other private files out of it. The last one shows which files Git would keep.

   ```sh
   git init -b main
   (printf '\n.env*\nnode_modules\n'; grep -v '^/' ../.gitignore) >> .gitignore
   git add --dry-run .
   ```

3. Read that list. A file with a password or a key must not be there. If one is, write its name in a line like this, and run the last line of step 2 again.

   ```sh
   echo "secrets.txt" >> .gitignore
   ```

4. Say which GitHub account this service uses, with its login name in place of `demo-work`. Two questions come first, for your name and your e-mail address. Return keeps what stands in brackets. Then Terminal says that the account was not set, and shows three steps. That is right, because GitHub does not know this folder yet.

   ```sh
   phd git account demo-work
   ```

5. Save the first version of the files.

   ```sh
   git add .
   git commit -m "First version"
   ```

6. Terminal showed three steps. Do the first one in the browser. It makes an empty repository on GitHub.
7. Let your token open the new repository too. [GitHub accounts](03-github.md#let-a-token-open-one-more-repository) shows how, under **Let a token open one more repository**.
8. Do the other two in Terminal. Copy each one from the word `git` to its end.
9. When Git asks for a password, paste the token and press Return. You see nothing while you paste.
10. Open Terminal in the master folder and run `phd link --all` again. It links only what is new.

![Terminal shows three steps that put the desktop app on GitHub](screen%20shots/git-account-new.webp)

**You should see** the service in the list with its address on GitHub.

**Claude can do steps 2, 3 and 5 for you.** Start Claude Code in the folder of the service and write: “Give this folder its own Git repository, and delete nothing. Show me the list of files before the first commit.” The other steps stay yours.

> **Keep keys out of every repository.** A `.gitignore` works only in its own repository, so each new one needs its own list. If a key was ever saved in Git, make a new key and switch the old one off. Deleting the file does not remove it from the earlier versions.

### If the service shared the repository of the master folder before

Then take it out there, after step 10. Run these lines in the master folder. Put a name with a space in quotes, such as `"mobile app"`.

```sh
git rm -r --cached backend
git commit -am "The backend has its own repository now"
```

Git writes `rm` beside each file, and yet nothing is deleted from this computer: `--cached` changes only the list of files in the master repository. The earlier versions of the service stay there too.

**On another computer**, the next `git pull` takes the files of this service out of the master folder.

1. Give what is left of its folder another name there. Files that Git never kept, such as `.env`, are still in it.
2. Download the service from its own repository, as in step 3 under [On another computer](#on-another-computer).
3. Copy files such as `.env` from the old folder into the new one.

## The GitHub account on this computer

Git sends the code from this computer to GitHub. Tell it once in each service which account to use.

1. Open Terminal in the folder of a service.
2. Run this line with the login name of its account.

   ```sh
   phd git account demo-work
   ```

3. Type the name and the e-mail address that your commits show. Return keeps what stands in brackets.
4. Save the new files of PhD Engineer and send them.

   ```sh
   git add .phd.json .phd CLAUDE.md
   git commit -m "Link to PhD Engineer"
   git push -u origin HEAD
   ```

5. When Git asks for a password, paste the token of this account and press Return. You see nothing while you paste.
6. Send the new state to the dashboard.

   ```sh
   phd git
   ```

![Git asks for the password of demo-work and sends the files](screen%20shots/first-push.webp)

**You should see** a line that begins with `branch` after the token, and a check mark after `phd git`. A Mac asks only once for each account and remembers the token. Do the same in the other services.

If step 3 ends with three steps in place of a check mark, the folder is not on GitHub yet. Do them first, as in steps 6 to 9 of **Give a folder its own repository**. Then go on with step 4.

**What this changes.** `phd git account` changes only the folder you are in: the account that Git uses there, and the name and e-mail address on your commits. The token never goes through `phd`. A Mac keeps it in Keychain together with the login name, so two accounts do not get mixed up. After the first push, Claude can send code from this folder with the same account.

**On Linux**, Git often keeps no password. It then asks at every push, and Claude cannot send anything. `phd git account` tells you so and shows the line that lets Git remember the token for ten hours.

**To see what is set**, run `phd git account` in one folder, or `phd git account --all` in the master folder.

## The GitHub account in the dashboard

The dashboard uses it to show pull requests. A **pull request** is a proposed change that waits for approval. Only an owner can choose accounts. A member sees which account a service uses.

1. Save each account once in [Settings → Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git). [GitHub accounts](03-github.md) shows how.
2. Open the project of the master folder and choose **Overview**. Go down to **Connected projects**.
3. Beside a service, choose **Choose account**.
4. Open the list **Choose an account** and choose the one you want.
5. Choose **Use it**.

![The services of My product, with the question whether the backend uses the account Work](screen%20shots/service-account.webp)

**You should see** the login name beside the service. Repeat it for the others. To take another account later, choose **Change** beside the service.

![All services of My product with their accounts, and a warning below the website](screen%20shots/services-table.webp)

A line below a service says what is missing there and what to do. In this picture, the computer uses another account for the website than the dashboard. After a change on the computer, run `phd git` in that folder, and the table shows it.

The master folder can stay without an address and without an account. With several computers, the table shows the one that reported last.

## Where to start Claude Code

| You want to | Start Claude Code in |
| --- | --- |
| Change one service | The folder of that service. Claude gets its rules, its board and its notes |
| Change several services together | The master folder. Write the card on the board of **My product** and name the services in it |

A conversation belongs to the project of the folder in which you started it. Claude knows the other services and tells you when a change here needs one there. It does not edit another service unless you ask.

**If Claude Code asks about an account before a push**, Claude wants to send code with another account than you chose. The question names both. Say no, and tell Claude to run the command that stands in the question. If the other account is right, say yes.

## Later

- **A new service.** Put its folder into the master folder and run `phd link --all` there again.
- **What must fit together.** Does the website call an address of the backend? Write that as a step under **SOP** in the project of the website. Claude reads it at the start of every conversation there.

### On another computer

1. Get `phd` there from [Connect](05-connect-mac.md).
2. Make a folder with the same name as the master folder and open Terminal in it.
3. Download each service with a line like this one. When Git asks for a password, paste the token of that account.

   ```sh
   git clone https://demo-work@github.com/demo-work/backend.git
   ```

4. Run `phd link --all` in the master folder.

**You should see** the projects you have. None is made twice, also when a folder has another name there, such as `desktop-app` for `desktop app`.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `unknown option --all` | `phd` on this computer is an older one. [Update it](05-connect-mac.md#update-an-existing-agent) |
| **No service with a Git repository of its own is in this folder** | You are in the folder of one service, or no service has a repository yet. Open the master folder, or [give a folder its own repository](#give-a-folder-its-own-repository) |
| `grep: ../.gitignore: No such file or directory` | The master folder has no such list. Go on, and read the list of files in step 3 with care |
| `Repository not found` | The repository is not on GitHub yet, its name is another one, or [the token does not open it yet](03-github.md#let-a-token-open-one-more-repository) |
| `Permission to … denied to …`, or error 403 | Git used the wrong account, or a token that may only read or does not open this repository. Run `phd git account` with the right login name and push again. The token needs [this repository](03-github.md#let-a-token-open-one-more-repository) and **Contents: Read and write** |
| `Authentication failed` | The token has ended or was not pasted whole. Run the same line again and paste a new one |
| `Updates were rejected` at the first push | The repository on GitHub is not empty. Make a new one there, without a README |
| Claude cannot push | Git waits for the token, and only you can paste it. Do one push yourself in Terminal |
| **this folder has an address with an SSH key** | The address begins with `git@`, and the key on this computer decides the account. To let the login name decide, run the line that stands below the message |
| The table shows an old state | Run `phd git` in that folder |

## Several apps in one Frappe bench

A bench is already a master folder: each app in `apps` has its own Git repository.

| Your apps | What to do |
| --- | --- |
| Share one team and one board | Keep one project for the whole bench. Each card names its app, and [each app keeps its own memory](06-work-with-claude.md#give-each-frappe-app-its-own-memory). |
| Need different GitHub accounts, or a board of their own | Make a separate project for each of these apps, as shown below. |

A project has one repository and one GitHub account. For a bench, that is the repository of its **project app**, so the dashboard shows the pull requests of that app only.

### Make an app a project of its own

```sh
cd ~/frappe-bench/apps/sales_app
phd link --create "Sales app"
```

1. Set the account for Git in this folder as in step 3, and the account of the project as in step 5.
2. Commit the new files in the repository of the app. `bench update` stops while files are not committed.
3. Start Claude Code in the folder of the app to work in this project. In the bench folder, Claude works in the project of the bench.
4. Connect the app with a website or a mobile app on **Overview**, as in step 6.

Cards, notes and memory that you wrote for this app before stay in the project of the bench.

### Link the bench folder

The bench folder needs a Git repository before you can link it. Run these lines once in the bench folder and keep their order. The first line lets Git keep only the files of PhD Engineer. The apps, the sites and their passwords stay out, also those of a site that you removed.

```sh
printf '\n/*\n!/.gitignore\n!/.phd.json\n!/.phd/\n!/CLAUDE.md\n!/.claude/\n!/phd documentation/\n' >> .gitignore
git init -b main
phd link --create "My bench"
```

**Check it before you save anything in Git.** Run `git add --dry-run .` in the bench folder. It lists what Git would keep: `.gitignore`, `.phd.json`, `CLAUDE.md`, and files in `.phd`, `.claude` and `phd documentation`. Nothing from `apps`, `sites` or `archived` may stand there.

#### If you linked a bench with this page on 27 December 2026

The first line was shorter then. It forgot the folder `archived`. `bench drop-site` puts a removed site there, with its password and a copy of its database.

1. Run the first line above once more in the bench folder.
2. Run `git ls-files archived`. If it prints nothing, you are done.
3. If it prints files, run `git rm -r --cached archived` and then `git commit -m "Keep removed sites out of Git"`. The files stay on your computer.
4. Older versions in Git still hold them. If you sent this repository to GitHub, change the passwords of those sites and of their databases.

Then run `phd index` and `phd git` in the bench folder. In the dashboard, open **Code → Frappe** and choose **Set as project app** beside the app you work on most. **Code → Git** shows the repository of that app, and shows none before you choose.

Leave the apps that belong to Frappe, such as `frappe` and `erpnext`, as they are. Claude reads them and never changes them.

---

[← Previous](12-backup.md)  ·  [Contents](README.md)
