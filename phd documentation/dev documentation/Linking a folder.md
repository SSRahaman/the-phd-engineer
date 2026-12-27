# Linking a folder

A link ties a Git repository on a computer to one project of the dashboard. `phd link` writes it to `.phd.json` in the top folder of the repository, where it is committed. Hooks, the documentation sync and every `phd` command find the project by the nearest `.phd.json` at or above the folder they run in (`findLink` in `the-phd-engineer/lib/project.mjs`).

| Folder | Where the link is written |
| --- | --- |
| A folder in a Git repository | The top folder of that repository, also when the command runs deeper inside |
| The main folder of a Frappe bench | That folder. It needs a Git repository of its own, although its apps have theirs |
| An app of a bench | The top folder of the app's repository. It is then a project of its own beside the bench |
| A repository inside another one | The inner repository. The outer one keeps its own link |

A conversation belongs to the project of the folder in which Claude Code was started (`CLAUDE_PROJECT_DIR`), then to the folder it works in.

## A folder inside a repository never moves the link

One repository has one link. Somebody with a backend and a website in one repository runs `phd link --create` in each folder. Until agent 0.3.6 every run moved the whole repository to the newest project, and only a grey line said so (#card1578).

`keepLink` in `lib/commands/link.mjs` now stops that. It stops when all of these are true:

1. The command runs in a folder inside the repository, not in its top folder.
2. The repository is linked already.
3. The project that is named or created is another one.

Nothing is written and no project is made. The message names the project that the repository belongs to and both ways on: give the folder a repository of its own, or run the same command in the top folder. There the link still moves, because a person who stands there means all of it.

The first link from a folder inside is still made for the whole repository, as before, and the answer now says so.

The two folders are compared by their number on the disk, not by name. A Mac opens the same folder as `Desktop` and `desktop`.

## Several services of one product

The user chapter `13-several-services.md` has the steps for a master folder with several services, and for bench apps with different GitHub accounts. They rest on two rules of the dashboard.

- **One project has one repository and one GitHub account.** With an account assigned, only the project's own address is used (`forgeRepo` in `src/lib/forgeAuth.ts`). A second app of a bench in another repository gets no pull requests there, and the answer says why.
- **Connected projects are one group.** Each member is told about all the others (`src/lib/connections.ts`). An app of a bench has its own connections under **Code → Frappe**.

## A Frappe project is a bench or one app

`phd link` in `apps/sales_app` makes a project that is that app alone. Its computer reports no list of apps, and one repository without an app name (`pushGit` and `indexTarget` in the agent's `lib/push.mjs`). Before #card1579 three pages took such a project for a bench.

| Page | A bench | One app alone |
| --- | --- | --- |
| **Overview → Connected projects** | Not shown: connections belong to each app. Shown when somebody connected the bench as a whole, so that a person sees it and can end it | Shown, as for every other project |
| **Code → Frappe** | The apps, the sites, the connections of the project app | Says that there is no list, and where the connections are |
| **Code → Git** | The repository of the project app | Its one repository |

- `OverviewTab.tsx` decides by the list of apps the computers reported. An empty list means one app alone.
- `repoIn` in `src/lib/deviceData.ts` finds the project's own repository by the app's name, then the one without a name. It never takes the first one: on a bench whose project app nobody had chosen, that was Frappe's own repository with its pull requests. Such a bench now shows none and says where to choose the app (`needsApp` in the answer of `GET /api/projects/ID/git`).

## One app never takes the place of its bench

Somebody links the bench, then runs `phd link`, `phd index` or `phd git` in `apps/hr_tools`. Until agent 0.3.6 that folder then stood for the whole bench: in **Devices**, in the Git report, which went from four repositories to one, and in the index (#card1657). `phd link` in such an app stops now. Older versions go on, and the `.phd.json` that one of them wrote into the app is still read, so the server decides too (`src/lib/benchReports.ts`). That file can be in the repository of the app. Then every clone and every worktree of it names the project of the bench, and the hooks send what is in the first two lines of this table as soon as somebody opens Claude there.

| What comes from the app | How the server knows it | What it does |
| --- | --- | --- |
| Its folder (`POST /api/agent/link`) | This computer's folder for the project is the bench, and the new one is `apps/<app>` in it. Or it is a clone or a worktree in any other place: its address, or else the name of its folder, is that of an app in the last Git report of this bench (`appOfBench`) | Keeps the bench. The answer has a sentence for the person, which every version of `phd` prints. The address of the app does not become the one of the project |
| Its Git report | One repository without an app name, in such a folder | Keeps the report of the bench and answers with 200 and `kept`. An error would stop the hooks of an older `phd` before they send the documentation |
| Its index | `root` is `apps/<app>` in this computer's bench. On another computer: that folder has the name of an app the bench reported, or the code lies in a folder with such a name. And it is not the app that the project shows | Refuses it with 409 and says where to run `phd index`. Only a person or Claude runs that command, and both read the answer |

- **An app that is the project stays as it is.** Its computer never named a bench as the folder of the project, and nobody reported a list of apps. Without such a list every index is taken.
- **A bench with one app of one's own is that app** until somebody chooses the project app. That holds also when the last report of the bench is from before the app was made. An older `phd` sends its list of the apps after the index, so a refusal would keep that list old and refuse for good. When the list has another app of one's own, the two cannot be told apart. The sentence then says to update `phd`.
- **A folder called `apps` alone proves nothing.** A bench can lie in one (`/srv/apps/frappe-bench`), and so can a clone of the project app under another name (`~/apps/sales`). Both report as before.
- **`phd index --app hr_tools` in the bench still shows that app.** `phd` sends the bench with it (`bench`). An older version does not, and its index is refused: choose **Set as project app** instead. An older version also goes on with the project app that it heard at its last `phd link`. After another choice it is refused in the bench too, so the sentence names both commands: `phd link`, then `phd index`.
- **Somebody who deleted the bench and kept a clone** runs `phd link --unlink` in the clone, then `phd link --project proj7`. The answer to `phd link` says so. A bench that was moved takes its new place at once, because it is no clone of an app.
- **A computer that this happened to before** has the app's folder in Devices until somebody runs `phd link` in the bench once. The same holds for a computer that never sent a Git report of its bench: nothing tells the server there that the folder is one.
- **An app that is a link** (`bench get-app --soft-link`) is in no report, because `phd` follows no link. `phd index` names it.
- **Another computer that has only a clone of `hr_tools`** reports one repository without a name. `listGitSnapshots` gives it the name when the bench of any computer has an app from the same address, or an app of that name while the clone lies in `apps/hr_tools`. So it is no longer shown as the project app. When two apps of the bench have one address, it says nothing.

`phd index` and `phd git` follow **Set as project app** at once: the answers to their reports name the project app (`heardApp` in the agent's `lib/push.mjs`, #card1659).

## Tests

`the-phd-engineer/test/cli.test.mjs`: "inside a repository, phd link never moves all of it to another project" covers two folders of one repository, a folder two levels down, a refresh, a folder that gets its own repository, and the move on purpose. "login → link → …" covers the first link from a folder inside, and "a Frappe bench …" the bench.

`test/benchReports.test.ts` in the dashboard covers what one app reports from its bench, from a clone on the same computer and on another one, and as a project of its own, with the requests of an older `phd`. `the-phd-engineer/test/bench-index.test.mjs` covers what `phd` sends and says.

`test/benchApp.test.ts` in the dashboard covers which repository belongs to one app alone, to a bench with a project app and to a bench without one: on the Git page, for pull requests and in what Claude is told.
