# Table of services

Somebody with one product has several repositories, and often several GitHub accounts. One table shows for each of them where it lives, which account works on it and what its computers last said (#card1611). How a computer finds out which account it uses: [Git accounts](Git%20accounts.md).

| Where | A row for each |
| --- | --- |
| **Overview → Connected projects** | Project of the group, this one included |
| **Code → Frappe → Apps** | App of the bench. The project app comes first, Frappe's own apps last |

`src/lib/services.ts` makes the rows for `GET /api/projects/ID/services`, and `ServicesTable.tsx` draws them. The page opens first and asks for the table then.

## Where each fact comes from

| Column | Source |
| --- | --- |
| Repository | The address saved with the account. Without an account it is the project's own address or the one from the last Git report. For an app it is the Git report, then the list of the bench: `bench get-app` calls the address `upstream`, and an older `phd` reports such an app without one |
| Folder, branch, changed files, last report | The newest Git report of any computer (`phd git`) |
| Open cards | The list the server keeps, without UAT and Done. Never by reading every card ([Database reads](Database%20reads.md)) |
| Another account | A computer says which login name its folder asks Git for (`account` in the Git report). When it is not the chosen one, the row names the computer, the folder and the two commands that mend it: `phd git account LOGIN`, and `phd git`, because the row shows what was sent. Only for a folder in the very repository of the row: a copy (a fork) is pushed with an account of its own |
| A project of its own | The folder of the app is linked to another project on a computer that sent the bench |

A row says what to do when something is missing. "No computer has sent this folder yet. Run `phd git` there." The master folder can stay without an address, so its row says **None needed** and nothing more (`master`: `phd link --all` gives it the role `master folder`). A bench in a group whose project app nobody has chosen says so (`needsApp`, the same question as in **Code → Git**): its computers send the apps, and none of them is the project yet.

An account works on github.com and on GitLab. In a row with a repository elsewhere there is nothing to choose, and it says so.

## The account of an app

Until December 2026 a project had one account, so only the project app of a bench could have pull requests. Now each app can have one. Why a bench is one project and each service one of its own: ADR-024 in `the-phd-engineer-project-dashboard/ARCHITECTURE.md`. It is stored in the project, in `projects.app_accounts`:

```json
{ "school_app": { "repoUrl": "https://github.com/demo-school/school_app", "forgeCredentialId": "…" } }
```

`src/lib/appAccounts.ts` alone reads and writes it. `forgeRepo` in `src/lib/forgeAuth.ts` is the one function that says which repository and which account a call uses: for pull requests, **Check GitHub**, the languages, the table and the brief.

| Who | What they can do |
| --- | --- |
| An owner in the browser | Choose, change and take away, in the row or under **Code → Git**. Both send `PUT /api/projects/ID/git/account` |
| A member, any computer, and so Claude | Read the login name, such as `demo-work`. It stands on every commit anyway |
| A key that an owner made with the permission **Admin** | Read what an owner reads, and change the project's own account with `PATCH /api/projects/ID`, as before. Not the account of another app: the address above takes nobody but an owner in the browser |
| A guest | Nothing |

Keep these rules when you change it:

- **Repository and account are saved together**, for the address that stood in the question. The rows change when a computer reports, so the question keeps the address it began with.
- **A report never moves an account**, and neither does the name of an app. An app that no computer has sent and that has no account gets none. `__proto__` and `../x` are no names of apps.
- **The project app has its account in the project's own two fields.** The form on Overview, the Git tab, `phd link` and the release before read those. It gets an entry of its own only when it is in another repository than the project.
- **The two fields belong to the app that is in their repository** (`pairHolder` in `src/lib/services.ts`), and to nobody when none is:
  - **Set as project app** moves no account. The fields stay with the first app, and the new project app stands in its own repository, without an account, until an owner chooses one.
  - A bench can be a repository itself, as `phd link --all` makes it. Then the fields are the bench's, and every app has its own entry or none.
  - A copy (a fork) of the project's repository has the same name as a rule. So the fields stay with an app while somebody works in one, and also when that computer sent the bench last.
- **The Git tab and every call for pull requests ask the same** (`repoOf`). The Git tab shows a new project app in its own repository, and its pull requests come when an owner has chosen an account for it. One case differs on purpose: when no app is known to be in the project's repository, the table gives it to none, and a call leaves it with the project app, unless the repository has the name of the bench folder. The project app can be in a copy with another name, and an owner chose this repository for it.
- **An app has one choice.** When an owner chooses or takes away and the two fields are the app's, an entry from before goes. Else the older one would come back.
- **An app is looked for in every report**, and in the list of the bench when no report has its address (`repoOf`). The newest computer can have the bench without this app, and its pull requests are not those of the project app then. An app whose address no computer has sent gets no pull requests at all, and neither does a mistyped name.
- **A deleted account is taken from every app that used it**, and no other one takes its place. When the release before deleted it, the choice is still there, and the row says **Account deleted**.
- **A renewed account must still reach every app that uses it.** Else the old one stays ([GitHub credential health](GitHub%20credential%20health.md)).
- **Only the login name leaves the server.** Ids, the names in the vault and the last characters of a key go to an owner or an **Admin** key alone, from `/api/settings/forge`. The whole key goes to nobody. So no answer holds a project as it is stored: `servedProject` takes the accounts out, and a key that somebody once typed into the address of a repository. That counts for the short name of a project too (`/api/ref`, `phd_resolve_ref`).

## What the projects share

Below the table of a group stands one text for all its projects (`GroupText.tsx`, #card1673). Until release 5 a person was asked for it only in the form that connects two projects. The words went into the group, and no page showed them again.

- **It is the `description` of the group.** `PATCH /api/groups/ID` takes `{ description, was: { description } }`. `was` is the text that the edit began from: when it is another one by now, the answer is 409 and nothing is saved ([Drafts](Drafts.md)). More than 40,000 characters are 413 and never cut, in `POST /api/groups` too. A caller without `was`, such as an older open tab, saves as before.
- **The form that connects a project adds one line** (`addToText` in `ConnectionsPanel.tsx`). It reads the text first, and again when somebody saved it in that moment. A line that already stands at the end is not added again: only the answer to the last try was lost (#card1797). It took the text that the page had loaded, so a tab from yesterday wrote over everything since.
- **A single app of a bench has roles and a note of its own**, in its row (`ConnectionRow` in `project/Connect.tsx`), and either end can change them. `PATCH /api/connections/ID` takes `{ role, note, was: { role, note } }` in the same way, and `inbound: true` from the page of the connected project ([Whose role it is](#whose-role-it-is)). A note has at most 4,000 characters. A longer one is refused when it is made as when it is changed, so Claude hears of it (`phd_connect_app`).
- **Claude is told the text once** (`shared` in `src/lib/connections.ts`). It stood beside each project and was cut there, so with six services Claude read its first words six times and its end never.

| Where Claude reads it | How much |
| --- | --- |
| The prompt and `phd_briefing` | 4,000 characters, as a quote: a heading in it must not end the list of the projects |
| The brief at a session start | 600 characters, on one line |
| `phd_project_context` | 6,000 characters, in `group.description`. A longer text would cost Claude the list of the projects |

## Who is connected

Two ways connect projects: the group, which `phd link --all` makes for a whole product, and the link of one app of a bench. `connectionsOf` in `src/lib/connections.ts` puts both into one list, and everything that says who is connected takes it from there (#card1718). A project that is reached both ways is named once, by its link, which says more. A bench is named once for each app that has a link. When its group names no app, the row of the group stands for the folder of the project app, and goes when that app has a link of its own.

| Who asks | What they get |
| --- | --- |
| The prompt, the briefs, the copy on a computer, `phd_project_context` | The list, and what the group shares |
| `phd_connections`, and **Code → Frappe → Connections** | The same list from `GET /api/projects/ID/connections?all=1`, as `connected`, with `shared` and `group: { name, app }`. Until release 5 both knew only the links of single apps, so after `phd link --all` they said that nothing is connected |
| **Overview → Connected projects** | `GET /api/projects/ID/connections` without `all`: only the links. The group is in the table beside them, and would be read a second time for nothing |

- The answer keeps `frappe` and `connections`, which an older session and an older open tab read.
- **Code → Frappe** is about the project app, and lists the projects of the group. When the group names another app of the bench, it says that they are on **Overview**. **A group that names no app means the project app** (`groupApp` in `connections.ts`, and `group.app` in the answer), as it does for who hears of a changed function (`buildsOn` in `appApi.ts`). There is no **Disconnect** beside them: that takes a whole project out of the product, and has one place, on **Overview**.

### Whose role it is

> The role beside a name is the role of **that** project, on every page and for Claude.

- In a group, each project has its own (`group_role`).
- The link of an app has one for each end: `role` is what the connected project is to the app, and `app_role` what the app is to that project. `toAppConnection` picks the one that belongs beside the name.
- `POST /api/projects/ID/connections` takes both, as `role` and `appRole`. The form on Overview is filled in on the page of the connected project, so what is typed there is the role of the bench. It was stored as the role of the other one, and the bench read that its mobile app is the backend.
- **A link from before release 5 has one role, and nobody can tell whose it is.** It is not changed: both ends show it, as before. When a person changes it at one end, the other end keeps what it showed.
- **Two apps of one bench can be linked with each other.** The project is the same at both ends, so `listAppConnections` goes by the app that is asked about: for each of the two, the other one is the far end.
- `phd_connect_app` takes both words too, as `role` and `appRole`. Without `appRole` the other project shows no role for the app until somebody writes one there.

## Disconnecting projects

**Disconnect projects** above the table and the broken chain in a row open one dialog (`project/DisconnectDialog.tsx`, #card1716). It takes one project or several out of the group and asks what happens to them: they stay in **Projects**, or they move to the Bin. In a terminal `phd unlink` asks the same, and unlinks the folder too ([Linking a folder](Linking%20a%20folder.md#taking-out-what-was-linked-by-mistake-phd-unlink)).

- **What is in a project stands there before the answer.** `GET /api/projects/ID/contents` counts it (`src/lib/projectContents.ts`), once for each project that is ticked. The button that deletes waits for these numbers. The one that only disconnects does not.
- **Every request says which group the person saw** (`was: { groupId }`). A project that somebody connected elsewhere meanwhile stays there.
- **A deletion is one request,** with no disconnection before it. The project goes to the Bin as it was, so it is connected again, with its role, when somebody restores it.
- **One that is refused does not stop the others.** When nobody answers, or the person may not do it, the rest is not tried (`takeOut` in `project/disconnect.ts`).
- **The page cannot reach a computer.** A folder stays linked until somebody runs `phd unlink` in it. So the dialog names those folders at the end, each with a line to paste into a terminal there. The line has `--here`, because the question about the project was answered on the page.
- **Another computer sent that path.** It is quoted whole. With a character in it that nobody sees, or on Windows, there is no line to copy (`unlinkCommand`).
- **Closed while it works,** it goes on, and a message says how it ended.
- **The row with the button is gone afterwards.** The keyboard goes on from the next row (`ui/keepFocus.ts`).

## On a small screen

The table turns into one block for each service when it has less than 860px. It goes by its own width and not by that of the window, because the sidebar takes 240px, 64px or nothing. It does not scroll inside itself, as other tables do: the list of accounts opens in it and would be cut off.

An address and a folder break behind a slash (`Place`). The columns may break anywhere, and Chrome would cut a name in its middle first.

## Tests

- `test/appAccounts.test.ts` tries the ways around the rules: a report with another address, another app's name, a computer without the app, a member, a key, a guest, an account of another server, a deleted account, a project from before.
- `test/services.test.ts` holds what the rows say, `test/pageReads.test.ts` what they read.
- `test/staleSaves.test.ts` saves the text and a note from an older page, `test/connections.test.ts` holds what Claude is told of them, who is connected, and the roles at both ends.
- `test/disconnect.test.ts` sends what the dialog sends to the real routes: one is refused, nobody answers, another group meanwhile, into the Bin and back.
- `test/storeSuite.ts` saves, changes and deletes accounts of apps on all databases, also while the release before saves the same project. `test/backupRestore.test.ts` takes them through a backup.
