[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# A Frappe bench and all its apps

A **bench** is the folder in which Frappe keeps everything on one computer: your apps, your sites and their settings. This page is for you if you have your own apps on Frappe, or want to begin with one. You do not have to be a developer. Do one step after the other.

**At the end** you have one project for the whole bench, and one board on which each card names its app. Each of your apps has its own GitHub account, its own rules and its own notes for Claude.

```text
frappe-bench/        the bench
├── apps/
│   ├── frappe/      a stock app
│   ├── sales_app/   your own app, on GitHub under demo-work
│   └── hr_tools/    your own app, on GitHub under demo-shop
├── sites/           your sites, with their data and passwords
└── archived/        sites and apps that you removed
```

| Word | What it means |
| --- | --- |
| **App** | A program that runs on Frappe. Each app has its own folder inside the folder `apps` |
| **Your own app** | An app that you or your team write. On this page they are `sales_app` and `hr_tools` |
| **Stock app** | An app from the makers of Frappe, such as `frappe` or `erpnext`. Claude reads it and never changes it |
| **Site** | What people open in the browser. It has its own data and uses the apps that you put on it |
| **Git** and **GitHub** | Git is the program on your computer that keeps every saved version of an app. GitHub is the website it sends them to |
| **Repository** | The place on GitHub that keeps every saved version of one app |
| **Account** | The name you sign in to GitHub with |
| **Token** | A password for programs. It opens only what you allow on GitHub |

Write your own names in place of `frappe-bench`, `shop.localhost`, `sales_app`, `hr_tools`, `demo-work` and `demo-shop`.

The dashboard has the same steps in short, under **Guide → A Frappe bench and all its apps**.

## Before you start

You need three things.

- **A bench.** If you have none, follow [the installation of Frappe](https://docs.frappe.io/framework/user/en/installation) up to the command `bench init`. Then type `cd ~`, and after it `bench init frappe-bench`, so that every line of this page fits as it stands. On Windows, Frappe runs inside Ubuntu, and so does everything on this page.
- **The helper `phd`** on the same computer. [Connect a Mac or Linux computer](05-connect-mac.md) shows how to get it. An older `phd` does not know every command of this page: [update it](05-connect-mac.md#update-an-existing-agent) first.
- **A token of your GitHub account.** [GitHub accounts](03-github.md) shows how to get one, and how to save the account in the dashboard. If your apps belong to several accounts, do both for each. Will you make a new app? It has no place on GitHub yet, so the token cannot name it. Choose **All repositories** under **Repository access**, or let the token open the new one in [step 3](#3-give-each-app-its-place-on-github).

Then see whether everything is ready.

1. Open Terminal. On a Mac, press Command and Space, type Terminal and press Return.
2. Go into the folder of the bench. Type this line and press Return. Is your bench somewhere else? Then type only `cd` and a space, drag the folder into Terminal and press Return. The word `cd` means "go into this folder".

   ```sh
   cd ~/frappe-bench
   ```

3. See your apps.

   ```sh
   bench version
   ```

4. See whether the helper is signed in.

   ```sh
   phd status
   ```

**You should see** the apps of your bench with their numbers, in a new bench only `frappe`, and then **signed in   yes**. The words **this folder not linked** are right for now, because step 4 links it.

Type every command of this page in the folder of the bench, unless a step names another folder.

## 1. Make a site

Do you have a site already? Go on with [step 2](#2-make-an-app-and-put-it-on-the-site).

1. Type this line and press Return.

   ```sh
   bench new-site shop.localhost
   ```

2. At **Enter mysql super user**, press Return.
3. At **MySQL root password**, type the password of the database and press Return. It was chosen when Frappe was installed. You see no letters while you type.
4. Wait half a minute. At **Set Administrator password**, choose a password for the site and keep it in your password manager.
5. Make it the site that `bench` uses when you name none.

   ```sh
   bench use shop.localhost
   ```

![Terminal makes the site shop.localhost and asks for two passwords](screen%20shots/bench-site.webp)

**You should see** `Current Site set to shop.localhost`. The words **Scheduler is disabled** before it are normal for a new site.

Does Terminal say **Access denied**? Then the password of the database was wrong. At the question about **rollback**, type `y` and press Return. After that, begin again at 1.

## 2. Make an app and put it on the site

Do you have your apps already? Go on with [step 3](#3-give-each-app-its-place-on-github).

1. Type this line with the name of your app. Use small letters, and `_` in place of a space.

   ```sh
   bench new-app sales_app
   ```

2. Answer the questions.

   | Question | Answer |
   | --- | --- |
   | **App Title** | Press Return |
   | **App Description** | One sentence, such as `Orders and invoices of the shop` |
   | **App Publisher** | The name of your company |
   | **App Email** | An e-mail address of your company |
   | **App License** | Press Return |
   | **Create GitHub Workflow action for unittests** | Press Return |
   | **Branch Name** | Press Return |

**You should see** the words `'sales_app' created at` and the folder of the app. More lines follow for about a minute. Then make your other apps in the same way, such as `hr_tools`.

Now open the site with your apps.

1. Put the apps on the site. Write the names of all your apps, with a space between them.

   ```sh
   bench --site shop.localhost install-app sales_app hr_tools
   ```

2. Start the site, and leave this window of Terminal open. Does the site run already? Press Control and C in its window first. After a new app it shows an error until it is started again.

   ```sh
   bench start
   ```

3. Open `http://localhost:8000` in your browser.
4. Sign in as **Administrator** with the password of the site.

**You should see** the words **Let's get your workspace ready**. Choose **Get Started** and answer the questions. To stop the site later, press Control and C in the first window. On a server that is always on, the sites run without `bench start`. Ask the person who looks after it to start them again.

For everything below, open a second window of Terminal and go into the folder of the bench again.

**An app from Frappe**, such as `blog`, is not made but fetched. The number is the version of your Frappe, which `bench version` shows.

```sh
bench get-app --branch version-16 blog
bench --site shop.localhost install-app blog
```

## 3. Give each app its place on GitHub

GitHub keeps a copy of your app and of all its earlier versions. `bench update` needs it too: an app without a place on GitHub is left out of every update.

Do this for your own apps only. A stock app has its place already.

1. Go into the folder of the app.

   ```sh
   cd ~/frappe-bench/apps/sales_app
   ```

2. Say which GitHub account this app uses, with its login name in place of `demo-work`.

   ```sh
   phd git account demo-work
   ```

3. Two questions ask for your name and your e-mail address. Your saved versions show them. Return keeps what stands in brackets.
4. Terminal now says that the account was not set, because the app has no address on GitHub yet, and shows three steps. Do the first one in the browser.
5. Does Terminal also show a line with `credential.helper`? Type it now. Then Git remembers the token, on Linux for ten hours, and Claude can send code too.
6. Do the second of the three steps here. Type only what stands after the colon.
7. Do the third one in the same way.
8. Git asks for a password, unless it knows this account already. Paste the token of the account and press Return. You see nothing while you paste.

![Terminal asks for a name and shows three steps that put sales_app on GitHub](screen%20shots/bench-github.webp)

**You should see** a last line that begins with `branch`, and the files of your app on GitHub. Do the same in the folder of `hr_tools`. It can use another account.

**A check mark in place of the three steps** means that the app has its place already. Type `git push` once, and paste the token when Git asks for it. If Git answers with a line that begins with `git push --set-upstream`, type that line.

**The line with `credential.helper`** comes on Linux, and on a Mac with the program `gh` of GitHub. On Linux, Git forgets the token after ten hours. Then do one `git push` yourself. Without such a line, Git remembers the token by itself.

**Is your token only for chosen repositories?** Then it cannot open the new one. Change it after the first of the three steps.

1. Open [Fine-grained tokens](https://github.com/settings/personal-access-tokens) on GitHub and choose the token.
2. Under **Repository access**, choose **Only select repositories** again. GitHub may show **All repositories** there, and that would open them all.
3. See that the list holds the new repository and all earlier ones.
4. Choose **Update token**.

**Which account does each app use?** This line in the folder of the bench lists them all.

```sh
phd git account --all
```

## 4. Link the bench

One command links the whole bench. It shows what it will do, and changes nothing before you say yes.

1. Go back into the folder of the bench.

   ```sh
   cd ~/frappe-bench
   ```

2. Type this line.

   ```sh
   phd link --all
   ```

3. Read the list. Each of your apps stands there, and the bench is **This folder**. To give the project another name, type `0`, press Return and type the name.
4. Type `y` and press Return.
5. Type the number of the app you work on most, and press Return. With only one app, this question does not come.

![Terminal lists the two apps of the bench, asks whether to go on, and which app you work on most](screen%20shots/bench-link.webp)

**You should see** a check mark beside **This folder**. The bench is now in **Projects**.

> **Never type `git init` or `git add` in the folder of the bench yourself.** The folder `sites` holds the passwords of your databases, and `phd link --all` keeps it out of Git. The folders `sites` and `archived` never leave your computer. Do not put them on GitHub or in a shared folder.

**Link the bench, not each app.** In the folder of an app, `phd link` stops and says that the app belongs to the bench. Only [an app with a board of its own](#an-app-with-a-board-of-its-own) is linked there.

**Linked the wrong bench?** Type `phd unlink` in its folder. It asks what happens with the project, and your apps and sites stay as they are. [Take out a project that was linked by mistake](13-several-services.md#take-out-a-project-that-was-linked-by-mistake) explains the answers.

### If you linked a bench with the older steps

Until 27 December 2026 this took three commands, and they forgot the folder `archived`. A removed site goes there, with its password and a copy of its data.

1. Type `phd link --all` in the folder of the bench.
2. If it asks **Go on?**, type `y` and press Return. This puts the list of what stays out of Git right.
3. Does Terminal say **Passwords of this bench are in its Git repository already**? Then run this. It is one command, so copy both lines. The files stay on your computer.

   ```sh
   git rm -r --cached archived &&
   git commit -am "Keep removed sites out of Git"
   ```

4. Older versions in Git still hold them. If you sent the bench to GitHub, change the passwords of those sites and of their databases.

**You should see** no such words when you type `phd link --all` again.

## 5. Choose the account of each app

Step 3 told your computer which account sends the code. The dashboard has to know it too: it uses the account to show pull requests. A **pull request** is a proposed change that waits for approval. Only an owner can choose accounts.

1. Open the project **frappe-bench** and choose **Code → Frappe**.
2. In the row of an app, choose **Choose account**.
3. Choose the account in the list.
4. Choose **Use it**.

![The tab Frappe with the apps of the bench, and the question whether hr_tools uses the account Shop](screen%20shots/bench-apps.webp)

**You should see** the login name beside the app. Repeat it for your other apps.

| What you see there | What it means |
| --- | --- |
| **Project app** | The app you work on most. **Code → Git** shows its repository. **Set as project app** in another row changes that |
| **Stock app, read-only** | An app of Frappe. It needs no account, and Claude never changes it |
| `3 files changed` | Three files on that computer are not saved yet |
| **Home Mac uses the account demo-work in …** | The computer sends code with another account than you chose. The line names the command that puts it right |

Is the account not in the list? Save it once in **Settings → Git credentials**. [GitHub accounts](03-github.md) shows how.

**A second look before each push.** If Claude wants to send code with another account than you chose, Claude Code asks you first and names both. Say no if you are not sure.

## 6. Write a card for one app, and let Claude do it

1. Open **Board** and choose **Add card** under **To do**.
2. Write what should be different afterwards, such as "A night shift counts as one day".
3. In the menu that says **The bench itself**, choose the app.
4. Choose **Add card**.

![A new card for the app hr_tools, before it is added to the board](screen%20shots/bench-card.webp)

**You should see** the card with the name of the app below its title. The menu **All apps** at the top of the board shows only the cards of one app. Now give the card to Claude.

1. In Terminal, go into the folder of that app.

   ```sh
   cd ~/frappe-bench/apps/hr_tools
   ```

2. Start Claude Code.

   ```sh
   claude
   ```

3. Write: "Look at the open cards of this app and begin with the first one."

**You should see** that Claude knows the card, the rules and the notes of this app.

| You want to | Start Claude Code in |
| --- | --- |
| Change one app | The folder of that app, such as `~/frappe-bench/apps/hr_tools` |
| Change several apps together, or the bench itself | `~/frappe-bench` |

**Claude keeps notes of its own.** What it learns about an app stands in the folder `.claude` of that app, and what all apps share in the `.claude` of the bench. In a new app it begins them first. They are sent to GitHub with the app, so your other computers get them too. [Give each Frappe app its own memory](06-work-with-claude.md#give-each-frappe-app-its-own-memory) has more.

## 7. Check it, save it and send it

1. When Claude has finished, the card stands under **UAT**, the list of what waits for you. Open it and read how to check it.
2. Try it on your site.
3. If it is right, choose **Accept** on the card, and it moves to **Done**. If not, write what is wrong in the box under **Review** and choose **Request rework**.
4. Tell Claude: "Commit your changes and push them." To commit is to save a version. To push is to send it to GitHub.
5. In the folder of the bench, see whether everything is sent.

   ```sh
   phd git
   ```

**You should see** `↑0` and the word `clean` beside each app. `1 changed` means that one file is not saved yet, and `↑1` that one version is not sent yet.

**Without Claude**, go into the folder of the app and type these lines. The words in quotes say what is new.

```sh
git add .
git commit -m "A night shift counts as one day"
git push
```

## 8. A rule or a note for one app

What you write for the bench holds in every app, so write it only once.

| You want to keep | Where | In the menu **App** |
| --- | --- | --- |
| A rule for every app | **SOP** | **The bench itself** |
| A rule for one app | **SOP** | The app |
| A fact or a decision about one app | **Knowledge → Memory** | The app |
| A fact about all apps, or about the sites | **Knowledge → Memory** | **The bench itself** |

1. Open **SOP**. It holds the rules that Claude follows.
2. Choose the app in the menu **App**.
3. Under **New step**, write the rule, such as "Ask before you change a shift of the past."
4. Choose **Add step**.

![The rules of the app hr_tools, with a new step that is ready to be added](screen%20shots/bench-rule.webp)

**You should see** the rule below the steps of the bench. In this app Claude follows both.

## 9. Later

### Another app

1. Make it as in [step 2](#2-make-an-app-and-put-it-on-the-site), and give it its place as in [step 3](#3-give-each-app-its-place-on-github).
2. Choose its account, as in [step 5](#5-choose-the-account-of-each-app).

**You should see** the new app under **Code → Frappe** and in the menu of a card. It comes there by itself after the next answer of Claude in the bench. To have it there at once, run `phd link --all` in the folder of the bench. An app that you remove goes the same way. Its cards stay.

### Update the bench

Frappe and all apps get their newest version.

1. See whether each of your own apps is `clean`. If one is not, `bench update` stops, so commit and push it first.

   ```sh
   phd git
   ```

2. Does the site run? If not, type this line in a second window of Terminal, in the folder of the bench, and leave that window open. Without it, the update stops halfway.

   ```sh
   bench start
   ```

3. Update everything. It takes a while, because it saves a copy of each site first.

   ```sh
   bench update
   ```

4. Start the site again: press Control and C in its window, and type `bench start`.
5. Send the new state to the dashboard.

   ```sh
   phd index
   phd git
   ```

**You should see** the new numbers of the apps under **Code → Frappe**.

**Does your site say "This site is in read-only mode"?** Then an update stopped halfway. Do the steps again. The words go away when `bench update` has reached its end.

> **Never use `--reset`**, although `bench` names it before it begins and when it stops. It throws away what you did not send to GitHub.

### The same bench on another computer

A bench is not copied. You make one there and get your apps from GitHub.

1. On the new computer, do [Before you start](#before-you-start) and [step 1](#1-make-a-site).
2. Get your app. When Git asks for a password, paste the token.

   ```sh
   bench get-app https://demo-work@github.com/demo-work/sales_app.git
   ```

3. Put it on the site. Repeat both steps for each app.

   ```sh
   bench --site shop.localhost install-app sales_app
   ```

4. Link the bench.

   ```sh
   phd link --all
   ```

5. Read the line **This folder**. It must name the project you have, such as `frappe-bench #proj1`. If it says **a new project**, type `0`, press Return and type the short name of your project. It stands on the project's page under **Overview**, beside **Reference**.
6. Type `y` and press Return.

![Terminal wants to make a new project, and the person types the short name of the one they have](screen%20shots/bench-second.webp)

**You should see** the same board, rules and notes.

**The data of your site does not come along.** Customers and orders are not on GitHub. They are in the backup of the site.

Git does not know you on this computer yet. Do this in the folder of each app, or Claude cannot save and send there.

1. Say which account the app uses, and answer the two questions.

   ```sh
   phd git account demo-work
   ```

2. On Linux, type this line too. Then Git remembers the token for ten hours.

   ```sh
   git config credential.helper "cache --timeout=36000"
   ```

3. Send once, and paste the token when Git asks for it.

   ```sh
   git push
   ```

**You should see** the words **Everything up-to-date**.

**Do you use both computers?** Type this line in the folder of the app before you begin, and you have what the other one sent.

```sh
git pull
```

### An app with a board of its own

One board is right for one team. If another team works on an app, or not everybody may see its cards, give it a project of its own.

1. Go into the folder of the app.

   ```sh
   cd ~/frappe-bench/apps/sales_app
   ```

2. Make the project. Write your own name for it.

   ```sh
   phd link --create "Sales app"
   ```

3. Save and send the three new files. `bench update` stops until this is done.

   ```sh
   git add .phd.json .phd CLAUDE.md
   git commit -m "Link the app to its project"
   git push
   ```

**You should see** **Sales app** in **Projects**. Claude uses it when you start it in this folder. Its pages have no menu **App**, because every rule and note you write there is for this one app. Cards and notes that the bench has for the app stay with the bench. To connect the app with a website, read [Several services in one folder](13-several-services.md). For a mobile app, read [A mobile app with a Frappe app behind it](15-mobile-app-and-frappe.md).

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `Cannot proceed with update: You have local changes in app "sales_app"` | Something in that app is not saved. Do [step 7](#7-check-it-save-it-and-send-it) for it, and type `bench update` again. Leave out the advice with `--reset` |
| `Service redis_cache is not running` | The site does not run, and the update needs it. Do the steps of [Update the bench](#update-the-bench) again |
| `Skipping pull for app sales_app` | The app had no place on GitHub at an earlier update. Do [step 3](#3-give-each-app-its-place-on-github) for it. Then type `bench include-app sales_app` in the folder of the bench |
| `Git is required to link this project` | You typed `phd link` in the folder of the bench. Type `phd link --all`. Do not type `git init` |
| `make apps/sales_app a repository first` | This app is not kept with Git yet. Type `git init` in the folder of the app, then the same command there again. Not in the folder of the bench |
| `unknown option --all` | `phd` on this computer is an older one. [Update it](05-connect-mac.md#update-an-existing-agent) |
| `Invalid username or token` | The token has ended or was not pasted whole. Type the same line again and paste a new one |
| `Repository not found` | The repository is not on GitHub yet, its name is another one, or this account or its token may not open it |
| Claude cannot push | Git waits for the token, and only you can paste it. Do one `git push` yourself in the folder of the app. On Linux, first type `git config credential.helper "cache --timeout=36000"` there, or Git forgets the token at once |
| `Please tell me who you are` | Git does not know your name in this folder. Type `phd git account demo-work` there and answer the two questions |
| **Code → Frappe** does not show a new app | It comes after the next answer of Claude in the bench. To have it there at once, type `phd link --all` in the folder of the bench |
| **Code → Frappe** shows an old state | Type `phd git` in the folder of the bench |
| Claude does not know a card | Open the card and look at its app. Start Claude Code in the folder of that app |
| `Site shop.localhost already exists` | You have a site with this name, or a command that was stopped halfway left one. Make the new one under another name. Never use `--force`, although `bench` names it: it throws the old site away |

---

[← Previous](13-several-services.md)  ·  [Contents](README.md)  ·  [Next · A mobile app with a Frappe app behind it →](15-mobile-app-and-frappe.md)
