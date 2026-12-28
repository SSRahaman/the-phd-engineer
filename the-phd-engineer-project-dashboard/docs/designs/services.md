# Services: one product, several repositories, several accounts

**State:** built on 27 Dec 2026 (#card1610, #card1611, #card1612). What the code does today, with its reasons, is in `phd documentation/dev documentation`:
`Linking a folder.md`, `Table of services.md` and `Git accounts.md`. Where this plan and those pages differ, the pages are right.

## What is missing

A product often lives in one **master folder**: a backend, a website, a mobile app and a desktop app side by side.
A Frappe bench is the same thing with apps. The owner asked how to manage such a folder, and how to give each
service its own Git and GitHub account.

| Today | Wanted |
|---|---|
| `phd link --create` in each folder, then one form for each connection | One command in the master folder |
| The GitHub account is chosen in the form of each project | One table with all services, and the account is chosen there |
| A bench has one GitHub account for all apps | An account for each app |
| Three `git` lines in each folder, typed by hand. A wrong account shows after the push | One command, and a word before the push |

## Decisions

1. **One repository stays one project.** GitHub gives access to a whole repository, never to a folder in it.
   The master folder and each service are projects, and a group connects them (`/api/groups`).
2. **A bench stays one project with one board for all its apps.** Each card names its app, and each app keeps its own
   memory. An app gets a project of its own only when a person runs `phd link --create` in its folder.
3. **`phd` never holds a key.** It sets which account Git asks for. Git and the Mac's Keychain keep the key, as before.
4. **`phd` shows first and asks once.** Nothing on the computer or in the dashboard changes before the answer.
5. **Only an owner sees or chooses accounts of the vault.** New for everybody who may open the project: the
   **login name** of the account chosen for it (`demo-work`). GitHub shows it on every commit and pull request, and without
   it no computer can tell that it uses another one. Guests do not get it. Keys, ids, labels of other accounts and
   the address of a private GitLab stay with the owner.

## 1. `phd link --all` (agent, #card1610)

Run in the master folder or anywhere in a bench. New module `lib/services.mjs` finds, `lib/commands/linkAll.mjs` asks and
does. `lib/commands/link.mjs` keeps the steps for one folder, in a function that both use.

### What it finds

- Every folder below, down to three levels, that has a Git repository of its own. It does not look inside a repository
  that it found, in hidden folders or in the folders that `lib/index/walk.mjs` skips.
- A folder without a repository of its own that holds a program (`package.json`, `pubspec.yaml`, `pyproject.toml`,
  `composer.json`, `go.mod`, `Cargo.toml`, `build.gradle`, `Gemfile`, an Xcode project …). It is named and left out, with the
  reason and the page of the Guide that helps.
- Another working copy of a repository that is in the list already (`git worktree`) is left out.
- In a bench: the apps (`scanBench`). Stock apps are named in one line and left alone.
- It refuses in the home folder and in `/`, and when it finds more than 30 repositories: "This is meant for the folder of one
  product."

### What it plans for each folder

| The folder | The plan |
|---|---|
| Is linked, and its project is there | Nothing |
| Its Git address or path belongs to a project (`/api/agent/resolve`) | Link it to that project |
| A project has the planned name already | Link it to that project, and say so |
| Anything else | A new project, named after the master folder and the folder: `My product backend` |

The master folder itself becomes a project too. If it has no Git repository, it gets one: `git init`, and a `.gitignore` that
leaves out the services. In a bench that file leaves out **everything** except the files of PhD Engineer, because `sites`
holds passwords. A new service gets its line in `.gitignore` the next time. A service that the master repository keeps
as a submodule gets none.

### What a person sees

```text
  My product holds 4 services

    1  backend       a new project "My product backend"      github.com/demo-work/backend
    2  website       is linked to Shop website #proj7        github.com/demo-shop/website
    3  mobile app    a new project "My product mobile app"   no address on GitHub yet
       desktop app   left out: it has no Git repository of its own

    0  This folder   a new project "My product". It gets a Git repository that leaves out the services

  The projects are connected, so Claude knows that they belong together.

  Go on? y for yes, n for no, or a number to change one:
```

A number asks: "A new name, the short name of a project such as #proj7, or - to leave this folder out". Then the plan is
shown again. After **y** there is one line for each folder, then what was left out and why, then what comes next (the table
in the dashboard, the account of each service, where to start Claude Code).

- `--check` shows the plan and ends. `--yes` does it without the question. Without a terminal and without `--yes` it shows
  the plan and says how to go on.
- One folder that fails does not stop the others. The end names it, and the command ends with 1. A second run does what is
  left and changes nothing else.
- After linking it sends the code index and the state of Git of every folder, so that the dashboard has something to show.
- In a bench with exactly one app of one's own, that app becomes the project app. With several, it asks which one a person works on
  most, and Return leaves it open.
- `phd link` in a bench or a master folder without a repository names `phd link --all` as the way on.

### Connecting

The group of the master project is used, or the group that one of the services is in already, or a new one with the name of the
product. A service that is in another group stays there and is named. The role is the name of the folder. What a person wrote
as a role or a note before is never changed.

## 2. An account for each app, and the table (dashboard, #card1611)

### Data

`projects.app_accounts`, a small JSON object on the project: `{ "<app>": { "repoUrl": "…", "forgeCredentialId": "…" } }`.
It needs no read of its own, and it goes to the Bin, into a backup and back with the project.

>>> RULE: the pair is saved together, by an owner, for the repository that was shown at that moment. A device's report never moves it. This
is the rule of `forgeRepo` for the project's own account (security review, round two and three).

- `PUT /api/projects/{id}/git/account` with `{ app, repoUrl, forgeCredentialId }`; `null` as the account takes the entry away.
  Owner only, checked with `assignmentError`, in the audit like the account of a project.
- One function answers "which repository and which account for this project and this app": the entry of the app if there is one,
  else what holds today. Everything that uses an account goes through it: the pull requests, opening and merging, **Check
  GitHub**, the languages, the list in **Settings → Git credentials** that names what uses an account, the check when
  an account is renewed, and what happens when an account is deleted.

### The table

`GET /api/projects/{id}/services` gives one row for each project of the group, this one included, or for each app of the
bench: name, reference, role, folder, repository, account, branch, changed files, open cards, which computer said so and when.

- A project in a group shows it in the panel **Connected projects**, in place of the list there.
- A bench shows it in **Code → Frappe**, in place of the list **Apps**. Stock apps stay in the list, without an account.
- The owner chooses the account in the row, with the same question as in the Git tab ("Use … on …?"). Everybody else reads
  the login name.
- A computer that uses another account than the chosen one is named in the row (see 3).
- On a phone each row becomes a short block. Nothing scrolls sideways.
- Limits for the reads stand in `test/pageReads.test.ts`. The page itself does not wait for the table.

### For the agent

- `GET /api/agent/accounts?project=<id>` → `{ "frappeApp": null, "project": { "repository": "github.com/demo-work/backend", "account": "demo-work" },
  "apps": { "sales_app": { "repository": "…", "account": "…" } } }`. `account` is a login name, or null when none is chosen.
- The brief of a session (`/api/agent/briefing`) has `project.gitAccount` for the project, or for the app it was asked for.
- A repository in the Git snapshot may carry `account`: the login name that this folder asks for, or null.

## 3. `phd git account` (agent, #card1612)

New module `lib/gitAccount.mjs`. `lib/git.mjs` stays read-only.

| Command | What it does |
|---|---|
| `phd git account` | Shows the account, the name and the address that Git uses in this folder, and the account of the project |
| `phd git account <login> [--name "…"] [--email "…"]` | Sets them for this repository only. What is not named stays. In a terminal it asks for a name and an address that are missing |
| `phd git account --all` | Shows one line for each service of a master folder or each app of a bench |

- **Set** means: for an address with https, the login name goes into the address if it holds one already, else into
  `credential.https://<host>.username` of the repository. `user.name` and `user.email` go into the repository. Never `--global`.
- An address that holds a **key** (`https://ghp_…@github.com/…`, as `bench get-app` can leave it) is not changed and not printed. The
  command says that a key stands in the address, and how to replace it.
- An address with `git@` uses an SSH key. The command says that the key decides, and sets only name and address.
- **Read** means: the login name in the address, else `credential.https://<host>.username`, else unknown. Unknown is never a warning.

### The word before a push

1. **At the start of a session** the hook compares the folder with `project.gitAccount`. If both are known and differ, the brief says so
   in one line, with the command that sets it right.
2. **Before Claude runs `git push`**, a `PreToolUse` hook does the same comparison and asks the person, with both names. It is registered
   for `git push` only, so no other command waits for it. It answers from what this computer knows already, never asks the
   network, and stays silent when anything is unknown or goes wrong.
3. `phd status` and `phd doctor` show the account when it differs.

A push that a person types is not stopped. If the account has no access, GitHub refuses it with its name.

## Not in this design

- `phd` does not create repositories on GitHub and does not split one repository into several.
- No sign-in to GitHub from `phd`.

## Build groups

| Part | What | Where |
|---|---|---|
| T | Section 1 | the agent |
| U | Section 3 | the agent |
| V | Section 2 | the dashboard |
| W | The Guide and the user pages for all three, tested in a real bench | both |
