[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# One product with several services

A product can have a backend, a website, a mobile app and a desktop app. You can keep them side by side in one **master folder**. Each service can still have its own board, its own rules for Claude, its own Git repository and its own GitHub account.

```text
My product/          the master folder
├── backend/
├── website/
├── mobile app/
└── desktop app/
```

Two facts explain the steps on this page.

- **GitHub gives access to a whole repository, never to one folder in it.** A service needs its own repository before it can have its own GitHub account.
- **In PhD Engineer, one repository is one project, and one project uses one GitHub account.**

Do you use Frappe? Read [Several apps in one Frappe bench](#several-apps-in-one-frappe-bench) first.

## 1. Choose how many repositories you want

| | One repository for everything | One repository for each service |
| --- | --- | --- |
| GitHub account | The same for all services | Each service can have its own |
| Board, rules and memory | One project for all services | One project for each service |
| Choose it when | One team works on everything with one account | Services have different accounts, teams or release dates |
| What to do | Run `phd link` once in the master folder. You are done. | Follow the steps below |

In one repository, a rule can still be for one service only. Open **SOP** in the project and give that step the folder of the service.

To see what you have now, open Terminal in the folder of one service and run this line. It changes nothing.

```sh
git rev-parse --show-toplevel
```

| It prints | What that means |
| --- | --- |
| The folder of the service | The service has its own repository. Go to step 3. |
| The master folder | The services share one repository. Go to step 2. |
| `not a git repository` | There is no repository yet. Go to step 2 and leave out its last command block. |

> **A link is for a whole repository.** In a service that shares the master repository, `phd link --create` links the whole master folder. If that has a project already, the command stops and changes nothing.
>
> An agent older than 0.3.6 does not stop. It moves the master folder to the new project. To put that right, run `phd link --project proj1` in the master folder. Write the reference of the right project in place of `proj1`.

## 2. Give a service its own repository

Do this for one service at a time. Your files stay where they are.

1. In the master folder, commit all open changes first.
2. On GitHub, sign in with the account that this service should use. Create an empty repository, for example `backend`. Do not add a README or other files there.
3. Open Terminal in the folder of the service and run these lines. The last one only shows which files would be saved.

```sh
cp -n ../.gitignore .gitignore
git init -b main
git add --dry-run .
```

**Read that list before you go on.** It must not name a key file, `.env` or `node_modules`. If it does, write that name into the `.gitignore` of this service and run the last line again.

Then save the first version and send it. Put your own name, address, account and repository in place of the examples.

```sh
git config user.name "Sam Office"
git config user.email "sam@office.example"
git add .
git commit -m "First version of the backend"
git remote add origin https://demo-work@github.com/demo-work/backend.git
git push -u origin main
```

Git asks for a password. Step 3 says what to enter.

Last, take the folder out of the master repository. Run these lines in the master folder.

```sh
printf '\n/backend/\n' >> .gitignore
git rm -r --cached backend
git add .gitignore
git commit -m "The backend has its own repository now"
```

`--cached` changes only the list of files in the master repository. Nothing is deleted from your computer, and the earlier versions of the folder stay in the history of the master repository. Put a name with a space in quotes, such as `"mobile app"`.

> **Keep keys out of every repository.** A `.gitignore` works only in its own repository, so each new repository needs its own. If a key was ever committed, make a new key and switch the old one off. Deleting the file does not remove it from the history.

You can also ask Claude: “Give the folder backend its own Git repository. Show me the list of files before the first commit, and delete nothing.”

## 3. Choose the account that Git uses on this computer

Your computer needs to know which GitHub account sends the code of a service. A new repository from step 2 has these settings already. For a service that had its own repository before, run these lines in its folder.

```sh
git remote set-url origin https://demo-work@github.com/demo-work/backend.git
git config user.name "Sam Office"
git config user.email "sam@office.example"
```

| Part | What it decides |
| --- | --- |
| `demo-work@` in the address | Which GitHub account signs in when code is sent or fetched in this folder |
| `user.name` and `user.email` | Which author the commits in this folder show |

Run the first `git push` yourself in Terminal. When Git asks for a password, paste a [token](https://github.com/settings/personal-access-tokens) of that account that has **Contents → Read and write** for this repository. A Mac keeps it in Keychain together with the account name, so two accounts do not get mixed up. After that, Claude can send code from this folder with the same account.

**Check your result.** Run `git ls-remote origin` in the folder. If the account can open the repository, you see a list of its branches. The command changes nothing.

GitHub describes [other ways to use several accounts on one computer](https://docs.github.com/en/account-and-profile/how-tos/account-management/managing-multiple-accounts).

## 4. Link each service to its own project

In the folder of the service, make a new project for it:

```sh
phd link --create "My product backend"
```

Is the project in the dashboard already? Then use its reference: `phd link --project proj1`. Repeat this in each service, and commit the new files `.phd.json`, `.phd` and `CLAUDE.md` in each repository. Other computers then know the project too.

**The master folder can be a project of its own.** It is a good place for work and documents that concern the whole product. It needs a Git repository too, and its `.gitignore` should name the folders of the services. Then run `phd link --create "My product"` there.

**Check your result.** Run `phd status` in each folder. The line **this folder** names the project of that service.

## 5. Choose the GitHub account of each project

The dashboard uses this account for pull requests, branch checks and languages.

1. As the owner, save each GitHub account once in **Settings → Git credentials**. [GitHub accounts](03-github.md) shows how.
2. Open the project of a service and choose **Overview → Edit**.
3. Check **Repository**, choose the account under **GitHub account**, and choose **Save**.
4. Repeat for the other services.

**Check your result.** Open **Code → Git** in the project. Beside **Pull requests**, the word **Using** is followed by the name of the account.

## 6. Connect the projects

Now tell Claude that the services belong together.

1. Open **My product** and choose **Overview**. Without a master project, begin with the backend.
2. Under **Connected projects**, choose **Connect a project**.
3. Choose the project of a service and write its role, for example `mobile app`.
4. In **What they share**, write what must fit together. For example: It calls the API in backend/src/api.
5. Choose **Connect**. Repeat for each service. One group holds them all, so you connect each service only once.

![The project My product with its backend and website connected, and the form that connects the mobile app](screen%20shots/connected-projects.png)

**You should see** the other services on the page of each of them. A new conversation in one service now begins with that list. Claude tells you when a change here needs a change there. It does not edit the other service unless you ask.

## 7. Work with several services

| You want to | Start Claude Code in |
| --- | --- |
| Change one service | The folder of that service. Claude gets the rules, the board and the memory of that project. |
| Change several services together | The linked master folder. Write the card on the board of **My product** and name the services in it. |

A conversation belongs to the project of the folder in which you started it.

**On another computer**, download the master repository first. Then download each service into it, set the account as in step 3 and run `phd link` in each folder.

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
